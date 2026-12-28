// Scripted ACP agent for deterministic stability tests (no real CLI, no network).
//
// It speaks the small JSON-RPC surface the bridge uses (`initialize`, `session/new`,
// `session/load`, `session/set_model`, `session/set_config_option`, `session/prompt`,
// `session/cancel`, `session/request_permission`) and injects faults by prompt keyword:
//   FAKE:echo <text>        reply with <text>
//   FAKE:wait-echo <ms> <t> reply with <t> after <ms>
//   FAKE:slow               stream ticks until cancelled, then answer `cancelled`
//   FAKE:hang               never answer and ignore session/cancel (watchdog test)
//   FAKE:crash              exit the process mid-turn with stderr output
//   FAKE:auth               answer `session/prompt` with a 401 JSON-RPC error
//   FAKE:perm               ask `session/request_permission`, reply with the outcome
// Environment switches:
//   FAKE_STARTUP_FAIL=auth|crash  exit before `initialize` (stderr explains why)
//   FAKE_PIDFILE                  append own pid on start
//   FAKE_CHILDPIDFILE             spawn a child process and append its pid (tree kill test)
//   FAKE_EVENTFILE                append lifecycle events (start/new/load/prompt/cancel/exit)

import { spawn } from "node:child_process"
import { appendFileSync } from "node:fs"

const eventFile = process.env.FAKE_EVENTFILE
const pidFile = process.env.FAKE_PIDFILE
const childPidFile = process.env.FAKE_CHILDPIDFILE

function record(file, line) {
  if (!file) return
  try {
    appendFileSync(file, `${line}\n`)
  } catch {
    // best effort
  }
}

function send(message) {
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`)
  } catch {
    process.exit(0)
  }
}

const startupFail = process.env.FAKE_STARTUP_FAIL
if (startupFail === "auth") {
  process.stderr.write("Error: 401 Unauthorized: token expired\n")
  process.exit(1)
}
if (startupFail === "crash") {
  process.stderr.write("fatal: simulated startup failure\n")
  process.exit(2)
}

record(pidFile, String(process.pid))
record(eventFile, `start ${process.pid}`)

let sleeper
if (childPidFile) {
  sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true })
  if (sleeper.pid) record(childPidFile, String(sleeper.pid))
}

let nextServerRequest = 9000
let sessionCounter = 0
// CodeBuddy launches with `--acp`; Doubao launches with `acp serve ...`.
const codebuddyShape = process.argv.includes("--acp") || process.env.FAKE_SHAPE === "codebuddy"
let modelId = codebuddyShape ? "cb-model-a" : "fake-model"
let effort = "high"
let thoughtLevel = "enabled"
let activePrompt
let pendingPermission

function codebuddyPermissionOptions() {
  return [
    { optionId: "allow_always", name: "Allow always", kind: "allow_always" },
    { optionId: "allow", name: "Allow once", kind: "allow_once" },
    { optionId: "reject", name: "Reject", kind: "reject_once" },
  ]
}

function configOptions() {
  if (codebuddyShape) {
    return [
      { type: "select", id: "mode", currentValue: "default", options: [{ value: "default", name: "Always Ask" }] },
      {
        type: "select",
        id: "model",
        currentValue: modelId,
        options: [
          { value: "cb-model-a", name: "Hy4.1 flash", _meta: { credits: "x0.00 credits", effortOptions: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] } },
          { value: "cb-model-b", name: "Hy4.1 flash", _meta: { credits: "x0.03 credits", effortOptions: [{ value: "max", name: "Max" }] } },
        ],
      },
      {
        type: "select",
        id: "thought_level",
        currentValue: thoughtLevel,
        options: [
          { value: "high", name: "High" },
          { value: "enabled", name: "On (default)" },
        ],
      },
    ]
  }
  return [
    { type: "select", id: "model", currentValue: modelId, options: [{ value: "fake-model", name: "Fake Model" }] },
    {
      type: "select",
      id: "effort",
      currentValue: effort,
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    },
  ]
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result })
}

function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } })
}

function chunk(sessionId, text) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  })
}

function thought(sessionId, text) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } } },
  })
}

function finishPrompt(stopReason) {
  if (!activePrompt) return
  const prompt = activePrompt
  activePrompt = undefined
  if (prompt.timer) clearInterval(prompt.timer)
  if (prompt.timeout) clearTimeout(prompt.timeout)
  reply(prompt.id, { stopReason })
}

function startPrompt(id, sessionId, text) {
  activePrompt = { id, sessionId, text, timer: undefined, timeout: undefined }
  const prompt = activePrompt

  if (text.includes("FAKE:hang")) {
    record(eventFile, "prompt hang")
    return
  }
  if (text.includes("FAKE:slow")) {
    record(eventFile, "prompt slow")
    prompt.timer = setInterval(() => thought(sessionId, "tick"), 150)
    return
  }
  if (text.includes("FAKE:crash")) {
    record(eventFile, "prompt crash")
    prompt.timeout = setTimeout(() => {
      process.stderr.write("fatal: simulated mid-turn crash\n")
      setTimeout(() => process.exit(3), 50)
    }, 250)
    return
  }
  if (text.includes("FAKE:auth")) {
    record(eventFile, "prompt auth")
    prompt.timeout = setTimeout(() => {
      if (activePrompt !== prompt) return
      activePrompt = undefined
      fail(id, -32000, "401 Unauthorized: token expired")
    }, 150)
    return
  }
  if (text.includes("FAKE:cb-tool")) {
    // CodeBuddy's real event order: progress tool_call, arg update, pending tool_call,
    // permission ask without title/kind, then a completed update carrying rawOutput.
    record(eventFile, "prompt cb-tool")
    const toolCallId = "cb-tool-1"
    const meta = { "codebuddy.ai/toolName": "Bash" }
    const update = (payload) =>
      send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: payload } })
    update({ sessionUpdate: "tool_call", toolCallId, title: "Bash", kind: "other", input: {}, rawInput: {}, _meta: meta, status: "in_progress" })
    update({ sessionUpdate: "tool_call_update", toolCallId, rawInput: {} })
    update({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "`echo cb-hello`",
      kind: "execute",
      rawInput: { command: "echo cb-hello", description: "Echo" },
      _meta: meta,
      status: "pending",
    })
    const requestId = ++nextServerRequest
    pendingPermission = { requestId, prompt, toolCallId }
    send({
      jsonrpc: "2.0",
      id: requestId,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId, rawInput: { command: "echo cb-hello", description: "Echo" }, _meta: meta },
        options: codebuddyPermissionOptions(),
      },
    })
    return
  }
  if (text.includes("FAKE:perm")) {
    record(eventFile, "prompt perm")
    const requestId = ++nextServerRequest
    pendingPermission = { requestId, prompt }
    send({
      jsonrpc: "2.0",
      id: requestId,
      method: "session/request_permission",
      params: codebuddyShape
        ? {
            sessionId,
            toolCall: {
              toolCallId: "fake-perm-call",
              rawInput: { command: "echo perm", description: "Perm" },
              _meta: { "codebuddy.ai/toolName": "Bash" },
            },
            options: codebuddyPermissionOptions(),
          }
        : {
            sessionId,
            toolCall: {
              toolCallId: "fake-perm-call",
              title: "Write",
              kind: "edit",
              locations: [{ path: "fake.txt" }],
              rawInput: { file_path: "fake.txt" },
            },
            options: [
              { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
              { optionId: "reject_and_stop", name: "Reject and stop", kind: "reject_once" },
            ],
          },
    })
    return
  }
  const waitEcho = /FAKE:wait-echo\s+(\d+)\s+([\s\S]+)/.exec(text)
  if (waitEcho) {
    const delay = Number(waitEcho[1])
    record(eventFile, `prompt wait-echo ${delay}`)
    prompt.timeout = setTimeout(() => {
      if (activePrompt !== prompt) return
      chunk(sessionId, waitEcho[2].trim())
      finishPrompt("end_turn")
    }, delay)
    return
  }
  const echo = /FAKE:echo\s+([\s\S]+)/.exec(text)
  if (echo) {
    record(eventFile, "prompt echo")
    chunk(sessionId, echo[1].trim())
    finishPrompt("end_turn")
    return
  }
  record(eventFile, "prompt default")
  chunk(sessionId, "fake-ok")
  finishPrompt("end_turn")
}

function cancelSession(sessionId) {
  record(eventFile, `cancel ${sessionId}`)
  if (!activePrompt || activePrompt.sessionId !== sessionId) return
  if (activePrompt.text.includes("FAKE:hang")) return
  pendingPermission = undefined
  finishPrompt("cancelled")
}

function handleMessage(message) {
  // Response to an agent -> client request (e.g. session/request_permission).
  if (message.method === undefined && message.id !== undefined) {
    if (pendingPermission && message.id === pendingPermission.requestId) {
      const pending = pendingPermission
      pendingPermission = undefined
      if (activePrompt !== pending.prompt) return
      const outcome = message.error ? { outcome: "error" } : (message.result?.outcome ?? { outcome: "missing" })
      const selected = outcome?.outcome === "selected" ? outcome.optionId : undefined
      record(eventFile, `perm-reply ${selected ?? outcome?.outcome ?? "unknown"}`)
      if (pending.toolCallId) {
        if (selected === "allow") {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: pending.prompt.sessionId,
              update: {
                sessionUpdate: "tool_call_update",
                toolCallId: pending.toolCallId,
                status: "completed",
                rawOutput: {
                  type: "text",
                  text: "Stdout: cb-hello\n\nStderr: (empty)\nExit Code: 0\nSignal: (none)\nWall Time: 0.1s",
                },
              },
            },
          })
          chunk(pending.prompt.sessionId, "cb-hello-done")
          finishPrompt("end_turn")
        } else {
          finishPrompt("cancelled")
        }
        return
      }
      const text = outcome?.outcome === "selected" ? `perm:${outcome.optionId}` : `perm:${outcome?.outcome ?? "unknown"}`
      chunk(pending.prompt.sessionId, text)
      finishPrompt("end_turn")
    }
    return
  }

  const { id, method, params } = message
  if (method === "initialize") {
    reply(id, { protocolVersion: 1, agentInfo: { name: "fake-acp", version: "1.0.0" }, agentCapabilities: { loadSession: true } })
    return
  }
  if (method === "session/new") {
    const sessionId = `fake-${process.pid}-${++sessionCounter}`
    record(eventFile, `new ${sessionId}`)
    reply(id, { sessionId, configOptions: configOptions() })
    return
  }
  if (method === "session/load") {
    record(eventFile, `load ${params?.sessionId}`)
    reply(id, { sessionId: params?.sessionId, configOptions: configOptions() })
    return
  }
  if (method === "session/set_model") {
    modelId = String(params?.modelId ?? modelId)
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params?.sessionId, update: { sessionUpdate: "config_option_update", configOptions: configOptions() } } })
    reply(id, {})
    return
  }
  if (method === "session/set_config_option") {
    if (codebuddyShape) {
      if (params?.configId === "model") modelId = String(params?.value ?? modelId)
      if (params?.configId === "thought_level") thoughtLevel = String(params?.value ?? thoughtLevel)
      record(eventFile, `set_config ${params?.configId} ${params?.value}`)
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: params?.sessionId, update: { sessionUpdate: "config_option_update", configOptions: configOptions() } },
      })
      reply(id, { configOptions: configOptions() })
      return
    }
    if (params?.configId === "effort") effort = String(params?.value ?? effort)
    reply(id, { configOptions: configOptions() })
    return
  }
  if (method === "session/prompt") {
    const text = Array.isArray(params?.prompt) ? params.prompt.map((part) => part?.text ?? "").join("") : ""
    record(eventFile, `prompt ${params?.sessionId}`)
    startPrompt(id, params?.sessionId, text)
    return
  }
  if (method === "session/cancel") {
    cancelSession(params?.sessionId)
    return
  }
  if (method === "notifications/initialized") return
  if (id !== undefined) fail(id, -32601, `method not supported: ${method}`)
}

let buffer = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunkText) => {
  buffer += chunkText
  let index
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    handleMessage(message)
  }
})
process.stdin.on("end", () => {
  record(eventFile, "exit")
  try {
    sleeper?.kill()
  } catch {
    // already gone
  }
  process.exit(0)
})
process.on("exit", () => {
  try {
    sleeper?.kill()
  } catch {
    // already gone
  }
})
