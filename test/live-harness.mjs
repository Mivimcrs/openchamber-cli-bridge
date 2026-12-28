// Manual live harness: drives the plugin's bridge + LanguageModelV3 against the real
// doubao CLI without OpenCode. Usage: node test/live-harness.mjs [cwd] [mode]
// Modes: basic (default), effort, resume, seed, tool, permission, cancel, cancel-permission, stability

import { existsSync } from "node:fs"
import path from "node:path"
import { BridgeManager, discoverModels } from "../src/bridge.ts"
import { DoubaoLanguageModel, registerBridge, retireBridge, conversationSeed } from "../src/language-model.ts"
import { resolveRuntime } from "../src/runtime.ts"
import { KIND_HEADER, PROVIDER_ID, ROUTE_HEADER, SESSION_HEADER } from "../src/config.ts"

const cwd = process.argv[2] ?? process.cwd()
const mode = process.argv[3] ?? "basic"
const resolved = resolveRuntime()
if (!("runtime" in resolved)) {
  console.error("RUNTIME ERROR:", resolved.error)
  process.exit(1)
}
const runtime = resolved.runtime

const memory = new Map()
const storage = {
  get: async (key) => memory.get(key),
  set: async (key, value) => {
    memory.set(key, value)
  },
  remove: async (key) => {
    memory.delete(key)
  },
}
function makeBridge(generation, extra = {}) {
  const bridge = new BridgeManager({
    runtime,
    directory: cwd,
    directoryOf: async () => cwd,
    storage,
    log: (message) => console.log(`[log:${generation}] ${message}`),
    ...extra,
  })
  registerBridge(generation, bridge)
  return bridge
}

const generation = "harness-generation"
const permissionChoice = process.argv[4] ?? "deny"
/** Set by `cancel-permission`: abort the turn shortly after the approval ask arrives. */
let abortOnPermission = undefined
// `permission` and `cancel-permission` need the CLI to ask, which only ask_always does.
const permissionStub =
  mode === "permission" || mode === "cancel-permission"
    ? async (input, signal) => {
        console.log("permission asked:", JSON.stringify(input).slice(0, 1200))
        if (mode === "permission") {
          console.log(`permission stub -> ${permissionChoice === "allow" ? "allowed" : "denied"}`)
          return permissionChoice === "allow" ? "allowed" : "denied"
        }
        abortOnPermission?.()
        return new Promise((resolve) => {
          if (signal.aborted) return resolve("interrupted")
          signal.addEventListener(
            "abort",
            () => {
              console.log("permission stub -> interrupted by stop")
              resolve("interrupted")
            },
            { once: true },
          )
        })
      }
    : undefined
const bridge = makeBridge(generation, {
  ...(mode === "permission" || mode === "cancel-permission" ? { permissionMode: "ask_always" } : {}),
  ...(permissionStub === undefined ? {} : { assertPermission: permissionStub }),
})
await bridge.loadCache()
const changed = await bridge.refreshModels(true)
console.log("models:", bridge.models.length, "changed:", changed)
if (mode === "effort") {
  for (const model of bridge.models.slice(0, 6)) {
    console.log(`  ${model.id} | ${model.name} | default=${model.defaultEffort} | ${model.efforts.join(",")}`)
  }
} else {
  console.log("discover:", JSON.stringify((await discoverModels(runtime, cwd)).models.slice(0, 3)))
}

async function turn({ sessionID, messageKey, text, modelId = "seed-2-2-preview", effort, prompt }) {
  const lm = new DoubaoLanguageModel(modelId)
  const started = Date.now()
  const fullPrompt = prompt ?? [
    { role: "system", content: "ignored system prompt" },
    { role: "user", content: [{ type: "text", text }] },
  ]
  const seed = conversationSeed(fullPrompt)
  const result = await lm.doStream({
    prompt: fullPrompt,
    headers: {
      [SESSION_HEADER]: sessionID,
      [KIND_HEADER]: "primary",
      [ROUTE_HEADER]: generation,
    },
    providerOptions: {
      [PROVIDER_ID]: {
        messages: ["system-0", messageKey],
        ...(effort === undefined ? {} : { effort }),
      },
    },
  })
  const parts = []
  const reader = result.stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
  }
  const textOut = parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join("")
  const reasoning = parts.filter((p) => p.type === "reasoning-delta").map((p) => p.delta).join("")
  const finish = parts.find((p) => p.type === "finish")
  const errors = parts.filter((p) => p.type === "error").map((p) => String(p.error?.message ?? p.error))
  const toolCalls = parts.filter((p) => p.type === "tool-call")
  const toolResults = parts.filter((p) => p.type === "tool-result")
  for (const call of toolCalls) {
    console.log(`  tool-call id=${call.toolCallId} name=${call.toolName} providerExecuted=${call.providerExecuted} input=${String(call.input).slice(0, 200)}`)
  }
  for (const result of toolResults) {
    console.log(
      `  tool-result id=${result.toolCallId} name=${result.toolName} isError=${result.isError} text=${JSON.stringify(String(result.result).slice(0, 160))}`,
    )
  }
  console.log(
    `turn ${messageKey} model=${modelId} effort=${effort ?? "-"} ms=${Date.now() - started} text=${JSON.stringify(textOut)} reasoningLen=${reasoning.length} toolCalls=${toolCalls.length} toolResults=${toolResults.length} finish=${JSON.stringify(finish?.finishReason)} errors=${JSON.stringify(errors)}`,
  )
  return { textOut, reasoning, finish, errors, parts, toolCalls, toolResults }
}

if (mode === "basic") {
  await turn({ sessionID: "harness-session-1", messageKey: "msg-1", text: "只回复两个字：收到" })
  // Duplicate of the same message id: must replay from cache, not call the CLI again.
  const t0 = Date.now()
  const dup = await turn({ sessionID: "harness-session-1", messageKey: "msg-1", text: "只回复两个字：收到" })
  console.log("duplicate replay ms:", Date.now() - t0, "sameText:", dup.textOut.length > 0)
  // Second turn on the same ACP session, different model.
  await turn({ sessionID: "harness-session-1", messageKey: "msg-2", text: "1+1 等于几？只回答数字", modelId: "person-deepseek-v4-1-flash-261017" })
} else if (mode === "effort") {
  await turn({ sessionID: "harness-session-effort", messageKey: "eff-1", text: "只回复两个字：收到", effort: "low" })
  await turn({ sessionID: "harness-session-effort", messageKey: "eff-2", text: "只回复两个字：好的", modelId: "person-deepseek-v4-1-flash-261017", effort: "max" })
} else if (mode === "resume") {
  const sessionID = "harness-session-resume"
  await turn({ sessionID, messageKey: "res-1", text: "记住暗号是：蓝鲸七号。只回复两个字：收到" })
  const stored = memory.get(`cli-bridge/doubao-cli/session/${sessionID}`)
  console.log("stored session mapping:", JSON.stringify(stored))
  // Simulate a plugin reload / service restart: a brand-new bridge with the same storage.
  await bridge.disposeAll()
  retireBridge(generation)
  const generation2 = "harness-generation-2"
  const bridge2 = makeBridge(generation2)
  await bridge2.loadCache()
  registerBridge(generation2, bridge2)
  const lm = new DoubaoLanguageModel("seed-2-2-preview")
  const result = await lm.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "刚才的暗号是什么？只回答暗号本身" }] }],
    headers: { [SESSION_HEADER]: sessionID, [KIND_HEADER]: "primary", [ROUTE_HEADER]: generation2 },
    providerOptions: { [PROVIDER_ID]: { messages: ["msg-res-2"] } },
  })
  let textOut = ""
  for await (const part of result.stream) if (part.type === "text-delta") textOut += part.delta
  console.log("resumed turn text:", JSON.stringify(textOut))
  await bridge2.disposeAll()
  retireBridge(generation2)
  console.log("done")
  process.exit(0)
} else if (mode === "seed") {
  const prompt = [
    { role: "user", content: [{ type: "text", text: "我叫小明，请记住。" }] },
    { role: "assistant", content: [{ type: "text", text: "好的，小明。" }] },
    { role: "user", content: [{ type: "text", text: "我叫什么名字？只回答名字" }] },
  ]
  await turn({ sessionID: "harness-session-seed", messageKey: "seed-1", text: "我叫什么名字？只回答名字", prompt })
} else if (mode === "tool") {
  const sessionID = `harness-session-tool-${Date.now()}`
  await turn({ sessionID, messageKey: "msg-tool", text: "运行命令 echo hello-cli-bridge，然后告诉我输出。" })
} else if (mode === "permission") {
  const sessionID = `harness-session-permission-${Date.now()}`
  const decision = permissionChoice === "allow" ? "allow" : "deny"
  const target = path.join(cwd, `harness-permission-${decision}.txt`)
  const existed = existsSync(target)
  console.log(`permission mode=${decision} target=${target} existedBefore=${existed}`)
  const result = await turn({
    sessionID,
    messageKey: `msg-permission-${decision}`,
    text: `用 Write 工具在工作目录创建文件 harness-permission-${decision}.txt，内容为 hello-permission，然后确认文件已创建。`,
  })
  console.log(`permission file exists after turn: ${existsSync(target)} (calls=${result.toolCalls.length} results=${result.toolResults.length})`)
} else if (mode === "cancel-permission") {
  const controller = new AbortController()
  const lm = new DoubaoLanguageModel("seed-2-2-preview")
  const started = Date.now()
  const result = await lm.doStream({
    prompt: [
      {
        role: "user",
        content: [{ type: "text", text: "用 Write 工具在工作目录创建文件 harness-cancel-permission.txt，内容 hello，然后确认。" }],
      },
    ],
    headers: { [SESSION_HEADER]: `harness-session-cancel-perm-${Date.now()}`, [KIND_HEADER]: "primary", [ROUTE_HEADER]: generation },
    providerOptions: { [PROVIDER_ID]: { messages: [`msg-cancel-perm-${Date.now()}`] } },
    abortSignal: controller.signal,
  })
  const reader = result.stream.getReader()
  let aborted = false
  // Stop shortly after the approval ask is pending, as a user pressing Stop would.
  abortOnPermission = () => {
    if (aborted) return
    setTimeout(() => {
      if (aborted) return
      aborted = true
      console.log("aborting while permission is pending")
      controller.abort()
    }, 500)
  }
  const abortTimer = setTimeout(() => {
    if (aborted) return
    aborted = true
    console.log("aborting: no permission ask arrived within 60s")
    controller.abort()
  }, 60000)
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.type === "finish" || value.type === "error") {
      console.log("end part:", value.type, value.type === "error" ? String(value.error?.message ?? value.error) : JSON.stringify(value.finishReason))
    }
  }
  clearTimeout(abortTimer)
  console.log("cancel-permission settled in ms:", Date.now() - started)
} else if (mode === "stability") {
  // Two sessions in parallel must not share context or CLI processes.
  const runId = Date.now()
  const sA = `harness-iso-A-${runId}`
  const sB = `harness-iso-B-${runId}`
  // Wording avoids the CLI's built-in memory tool ("记住暗号" triggers it and that memory is
  // shared across ACP sessions inside the CLI itself, which would defeat an isolation test).
  await Promise.all([
    turn({ sessionID: sA, messageKey: `iso-a1-${runId}`, text: "本次对话的标记是 MARK-A1。只回复：好" }),
    turn({ sessionID: sB, messageKey: `iso-b1-${runId}`, text: "本次对话的标记是 MARK-B2。只回复：好" }),
  ])
  const [a2, b2] = await Promise.all([
    turn({ sessionID: sA, messageKey: `iso-a2-${runId}`, text: "本次对话的标记是什么？只回答标记本身" }),
    turn({ sessionID: sB, messageKey: `iso-b2-${runId}`, text: "本次对话的标记是什么？只回答标记本身" }),
  ])
  const mapA = memory.get(`cli-bridge/doubao-cli/session/${sA}`)
  const mapB = memory.get(`cli-bridge/doubao-cli/session/${sB}`)
  const isolated =
    a2.textOut.includes("MARK-A1") &&
    !a2.textOut.includes("MARK-B2") &&
    b2.textOut.includes("MARK-B2") &&
    !b2.textOut.includes("MARK-A1")
  console.log(
    "isolation ok:",
    isolated,
    "distinctAcpSessions:",
    Boolean(mapA && mapB) && mapA.acpSessionId !== mapB.acpSessionId,
    "A:",
    JSON.stringify(a2.textOut),
    "B:",
    JSON.stringify(b2.textOut),
  )

  // Cancel mid-turn, then continue the same session: context must survive.
  const sC = `harness-cancel-next-${runId}`
  await turn({ sessionID: sC, messageKey: `cn-1-${runId}`, text: "本次对话的标记是 MARK-C3。只回复：好" })
  const controller = new AbortController()
  const lm = new DoubaoLanguageModel("seed-2-2-preview")
  const started = Date.now()
  const res = await lm.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "数到100，每个数字一行" }] }],
    headers: { [SESSION_HEADER]: sC, [KIND_HEADER]: "primary", [ROUTE_HEADER]: generation },
    providerOptions: { [PROVIDER_ID]: { messages: [`cn-2-${runId}`] } },
    abortSignal: controller.signal,
  })
  const reader = res.stream.getReader()
  setTimeout(() => controller.abort(), 1500)
  let finishPart
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.type === "finish") finishPart = value
    if (value.type === "error") console.log("cancel error:", String(value.error?.message ?? value.error))
  }
  console.log("cancel finish:", JSON.stringify(finishPart?.finishReason), "ms:", Date.now() - started)
  const after = await turn({ sessionID: sC, messageKey: `cn-3-${runId}`, text: "本次对话的标记是什么？只回答标记本身" })
  console.log("after-cancel answer:", JSON.stringify(after.textOut), "keptContext:", after.textOut.includes("MARK-C3"))
} else if (mode === "cancel") {
  const controller = new AbortController()
  const lm = new DoubaoLanguageModel("seed-2-2-preview")
  const result = await lm.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "数到100，每个数字一行" }] }],
    headers: { [SESSION_HEADER]: "harness-session-3", [KIND_HEADER]: "primary", [ROUTE_HEADER]: generation },
    providerOptions: { [PROVIDER_ID]: { messages: ["msg-cancel"] } },
    abortSignal: controller.signal,
  })
  const reader = result.stream.getReader()
  let chunks = 0
  setTimeout(() => controller.abort(), 1500)
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.type === "text-delta") chunks += 1
    if (value.type === "finish" || value.type === "error") {
      console.log("end part:", value.type, value.type === "error" ? String(value.error?.message ?? value.error) : JSON.stringify(value.finishReason))
    }
  }
  console.log("cancel test chunks:", chunks)
}

await bridge.disposeAll()
retireBridge(generation)
console.log("done")
