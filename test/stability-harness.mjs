// Deterministic stability harness against `test/fake-acp.mjs` (no real CLI, no network).
// Usage: node test/stability-harness.mjs
// Covers: discovery failure placeholder + recovery, parallel session isolation,
// process-tree reclamation, mid-turn crash recovery, cancel-then-next-turn,
// and the 8s cancel watchdog killing a hung CLI before the next turn reloads the session.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { BridgeManager } from "../src/bridge.ts"
import { CliLanguageModel, registerBridge, retireBridge } from "../src/language-model.ts"
import { CODEBUDDY_PROFILE, DOUBAO_PROFILE } from "../src/profiles.ts"
import {
  KIND_HEADER,
  PROVIDER_ID,
  ROUTE_HEADER,
  SESSION_HEADER,
  UNAVAILABLE_MODEL_ID,
  UNAVAILABLE_MODEL_NAME,
} from "../src/config.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const runDir = path.resolve(here, "..", "..", "tmp", "fake-run")
mkdirSync(runDir, { recursive: true })
const fakeScript = path.join(here, "fake-acp.mjs")
const runtime = { node: process.execPath, script: fakeScript }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failures = 0
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ""}`)
  }
}

function freshFile(name) {
  const file = path.join(runDir, name)
  writeFileSync(file, "", "utf8")
  return file
}
function readLines(file) {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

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

let generationCounter = 0
function makeBridge(options = {}) {
  const generation = `stability-${++generationCounter}`
  const logs = []
  const bridge = new BridgeManager({
    runtime,
    directory: runDir,
    directoryOf: async () => runDir,
    storage,
    log: (message) => logs.push(message),
    ...options,
  })
  registerBridge(generation, bridge)
  return { bridge, generation, logs }
}

function promptFor(text) {
  return [
    { role: "system", content: "ignored" },
    { role: "user", content: [{ type: "text", text }] },
  ]
}

async function runStream(
  generation,
  { sessionID, text, abortAfterMs, onAbort, signal, profile = DOUBAO_PROFILE, model = "fake-model", effort } = {},
) {
  const lm = new CliLanguageModel(profile, model)
  const controller = new AbortController()
  let abortTimer
  if (abortAfterMs !== undefined) {
    abortTimer = setTimeout(() => {
      onAbort?.()
      controller.abort()
    }, abortAfterMs)
  }
  const started = Date.now()
  const result = await lm.doStream({
    prompt: promptFor(text),
    headers: { [SESSION_HEADER]: sessionID, [KIND_HEADER]: "primary", [ROUTE_HEADER]: generation },
    providerOptions: {
      [profile.id]: {
        messages: [`msg-${sessionID}-${Date.now()}`],
        ...(effort === undefined ? {} : { effort }),
      },
    },
    abortSignal: signal ?? controller.signal,
  })
  const parts = []
  for await (const part of result.stream) parts.push(part)
  if (abortTimer) clearTimeout(abortTimer)
  return {
    parts,
    elapsed: Date.now() - started,
    text: parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join(""),
    finish: parts.find((p) => p.type === "finish"),
    errors: parts.filter((p) => p.type === "error").map((p) => String(p.error?.message ?? p.error)),
  }
}

function setEnv(values) {
  const saved = {}
  for (const [key, value] of Object.entries(values)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Discovery failure (login expired) publishes an explanatory placeholder, then recovers.
// ---------------------------------------------------------------------------
{
  let restore = setEnv({ FAKE_STARTUP_FAIL: "auth", FAKE_PIDFILE: undefined, FAKE_EVENTFILE: undefined, FAKE_CHILDPIDFILE: undefined })
  const { bridge, generation, logs } = makeBridge()
  let announced = 0
  bridge.onCatalogChanged(() => {
    announced += 1
  })
  const changed = await bridge.refreshModels(true)
  check("discovery failure returns false", changed === false)
  check("discovery failure logs the reason", logs.some((line) => line.includes("model discovery failed")), logs.join(" | "))
  check("discovery failure publishes placeholder model", bridge.models.length === 1 && bridge.models[0].id === UNAVAILABLE_MODEL_ID && bridge.models[0].name === UNAVAILABLE_MODEL_NAME, JSON.stringify(bridge.models))
  check("discovery failure notifies provider", announced >= 1, `announced=${announced}`)

  const placeholder = new CliLanguageModel(DOUBAO_PROFILE, UNAVAILABLE_MODEL_ID)
  const { stream } = await placeholder.doStream({ prompt: [], headers: {} })
  let placeholderText = ""
  for await (const part of stream) if (part.type === "text-delta") placeholderText += part.delta
  check("placeholder explains login fix", placeholderText.includes("doubao login") && placeholderText.includes("doubao auth status"), placeholderText)

  let directError = ""
  try {
    await bridge.runTurn({
      sessionID: "auth-fail-session",
      messageKey: "m-auth-1",
      model: "fake-model",
      text: "hello",
      signal: new AbortController().signal,
      emit: () => {},
    })
  } catch (error) {
    directError = String(error?.message ?? error)
  }
  check("startup auth failure surfaces error with login hint", directError.includes("401") && directError.includes("doubao login"), directError)

  restore()
  restore = setEnv({ FAKE_STARTUP_FAIL: undefined })
  const recovered = await bridge.refreshModels(true)
  check("discovery recovers after login restored", recovered === true && bridge.models.length === 1 && bridge.models[0].id === "fake-model", JSON.stringify(bridge.models))
  check("recovery clears the failure placeholder", !logs.some((line) => line.includes("model discovery failed: ") && line.includes("recovered")), "")
  check("recovery notifies provider again", announced >= 2, `announced=${announced}`)
  await bridge.disposeAll()
  retireBridge(generation)
  restore()
}

// ---------------------------------------------------------------------------
// 2. Parallel multi-session isolation + process tree reclamation on disposeAll.
// ---------------------------------------------------------------------------
{
  const pidFile = freshFile("pids-isolation.txt")
  const childPidFile = freshFile("children-isolation.txt")
  const eventFile = freshFile("events-isolation.txt")
  const { bridge, generation } = makeBridge()
  // Discovery runs its own throwaway child; keep it out of the pid files.
  await bridge.refreshModels(true)
  const restore = setEnv({ FAKE_PIDFILE: pidFile, FAKE_CHILDPIDFILE: childPidFile, FAKE_EVENTFILE: eventFile, FAKE_STARTUP_FAIL: undefined })

  const [a, b] = await Promise.all([
    runStream(generation, { sessionID: "iso-A", text: "FAKE:wait-echo 900 ISO-SECRET-A" }),
    runStream(generation, { sessionID: "iso-B", text: "FAKE:wait-echo 100 ISO-SECRET-B" }),
  ])
  check("parallel session A gets only its own answer", a.text.includes("ISO-SECRET-A") && !a.text.includes("ISO-SECRET-B"), a.text)
  check("parallel session B gets only its own answer", b.text.includes("ISO-SECRET-B") && !b.text.includes("ISO-SECRET-A"), b.text)
  const pids = [...new Set(readLines(pidFile).map(Number))]
  const childPids = [...new Set(readLines(childPidFile).map(Number))]
  check("parallel sessions run separate CLI processes", pids.length === 2, `pids=${pids.join(",")}`)
  check("each CLI process spawned its child", childPids.length === 2, `children=${childPids.join(",")}`)
  const storedA = memory.get("cli-bridge/doubao-cli/session/iso-A")
  const storedB = memory.get("cli-bridge/doubao-cli/session/iso-B")
  check("sessions map to distinct ACP sessions", Boolean(storedA && storedB) && storedA.acpSessionId !== storedB.acpSessionId, JSON.stringify({ storedA, storedB }))
  check("all processes alive before dispose", pids.every(alive) && childPids.every(alive))

  await bridge.disposeAll()
  await sleep(400)
  check("disposeAll reclaims CLI process trees", pids.every((pid) => !alive(pid)) && childPids.every((pid) => !alive(pid)), JSON.stringify({ pids: pids.map(alive), children: childPids.map(alive) }))
  check("disposeAll keeps session mappings for reload", Boolean(memory.get("cli-bridge/doubao-cli/session/iso-A")) && Boolean(memory.get("cli-bridge/doubao-cli/session/iso-B")))
  retireBridge(generation)
  restore()
}

// ---------------------------------------------------------------------------
// 3. Mid-turn crash: error reaches the caller, next turn reloads the ACP session.
// ---------------------------------------------------------------------------
{
  const pidFile = freshFile("pids-crash.txt")
  const eventFile = freshFile("events-crash.txt")
  const restore = setEnv({ FAKE_PIDFILE: pidFile, FAKE_EVENTFILE: eventFile, FAKE_CHILDPIDFILE: undefined, FAKE_STARTUP_FAIL: undefined })
  const { bridge, generation } = makeBridge()
  await bridge.refreshModels(false)

  const crashed = await runStream(generation, { sessionID: "crash-A", text: "FAKE:crash" })
  check("mid-turn crash surfaces one error", crashed.errors.length === 1 && crashed.errors[0].includes("进程已退出"), JSON.stringify(crashed.errors))
  check("mid-turn crash includes CLI stderr", crashed.errors[0]?.includes("simulated mid-turn crash"), crashed.errors[0])
  check("mid-turn crash has no finish part", crashed.finish === undefined)

  const next = await runStream(generation, { sessionID: "crash-A", text: "FAKE:echo recovered-after-crash" })
  check("next turn after crash succeeds", next.text === "recovered-after-crash" && next.errors.length === 0, JSON.stringify(next))
  const events = readLines(eventFile)
  check("next turn after crash reloads the ACP session", events.some((line) => line.startsWith("load ")), events.join(" | "))
  const [firstPid] = [...new Set(readLines(pidFile).map(Number))]
  await bridge.disposeAll()
  await sleep(300)
  check("crashed/restarted process is reclaimed", !alive(firstPid))
  retireBridge(generation)
  restore()
}

// ---------------------------------------------------------------------------
// 4. Cancel a slow turn, then continue on the same live CLI process.
// ---------------------------------------------------------------------------
{
  const pidFile = freshFile("pids-slow.txt")
  const eventFile = freshFile("events-slow.txt")
  const restore = setEnv({ FAKE_PIDFILE: pidFile, FAKE_EVENTFILE: eventFile, FAKE_CHILDPIDFILE: undefined, FAKE_STARTUP_FAIL: undefined })
  const { bridge, generation } = makeBridge()
  await bridge.refreshModels(false)

  let abortedAt = 0
  const slow = await runStream(generation, {
    sessionID: "slow-A",
    text: "FAKE:slow",
    abortAfterMs: 600,
    onAbort: () => {
      abortedAt = Date.now()
    },
  })
  check("slow turn stops as cancelled without errors", slow.finish?.finishReason?.raw === "cancelled" && slow.errors.length === 0, JSON.stringify({ finish: slow.finish, errors: slow.errors }))
  check("slow turn stops promptly after abort", Date.now() - abortedAt < 4000, `afterAbortMs=${Date.now() - abortedAt}`)
  const [pidBefore] = [...new Set(readLines(pidFile).map(Number))]
  check("cancelled slow turn leaves the CLI process alive", alive(pidBefore))

  const next = await runStream(generation, { sessionID: "slow-A", text: "FAKE:echo same-process-after-cancel" })
  check("next turn after cancel succeeds", next.text === "same-process-after-cancel" && next.errors.length === 0, JSON.stringify(next))
  const [pidAfter] = [...new Set(readLines(pidFile).map(Number))]
  check("next turn after cancel reuses the same CLI process", pidAfter === pidBefore, `${pidBefore} -> ${pidAfter}`)
  await bridge.disposeAll()
  await sleep(300)
  check("slow-turn process is reclaimed", !alive(pidBefore))
  retireBridge(generation)
  restore()
}

// ---------------------------------------------------------------------------
// 5. Watchdog: a CLI that ignores session/cancel is killed after ~8s; next turn reloads.
// ---------------------------------------------------------------------------
{
  const pidFile = freshFile("pids-hang.txt")
  const childPidFile = freshFile("children-hang.txt")
  const eventFile = freshFile("events-hang.txt")
  const { bridge, generation, logs } = makeBridge()
  await bridge.refreshModels(false)
  const restore = setEnv({ FAKE_PIDFILE: pidFile, FAKE_CHILDPIDFILE: childPidFile, FAKE_EVENTFILE: eventFile, FAKE_STARTUP_FAIL: undefined })

  let abortedAt = 0
  const hung = await runStream(generation, {
    sessionID: "hang-A",
    text: "FAKE:hang",
    abortAfterMs: 500,
    onAbort: () => {
      abortedAt = Date.now()
    },
  })
  const stopDelay = Date.now() - abortedAt
  check("hung turn ends as cancelled", hung.finish?.finishReason?.raw === "cancelled" && hung.errors.length === 0, JSON.stringify({ finish: hung.finish, errors: hung.errors }))
  check("watchdog fires after ~8s", stopDelay >= 7500 && stopDelay <= 12000, `stopDelayMs=${stopDelay}`)
  check("watchdog logged the kill", logs.some((line) => line.includes("killing the CLI process tree")), logs.join(" | "))
  // dispose() rejects the pending prompt before taskkill finishes; give the kill a moment.
  await sleep(1000)
  const hungPids = [...new Set(readLines(pidFile).map(Number))]
  const hungChildren = [...new Set(readLines(childPidFile).map(Number))]
  check("watchdog kills the whole process tree", hungPids.every((pid) => !alive(pid)) && hungChildren.every((pid) => !alive(pid)), JSON.stringify({ pids: hungPids.map(alive), children: hungChildren.map(alive) }))

  const next = await runStream(generation, { sessionID: "hang-A", text: "FAKE:echo revived-after-watchdog" })
  check("next turn after watchdog succeeds", next.text === "revived-after-watchdog" && next.errors.length === 0, JSON.stringify(next))
  const events = readLines(eventFile)
  check("next turn after watchdog reloads the ACP session", events.some((line) => line.startsWith("load ")), events.join(" | "))
  const allPids = [...new Set(readLines(pidFile).map(Number))]
  check("next turn started a fresh CLI process", allPids.length === 2 && allPids[0] !== allPids[1], allPids.join(","))
  await bridge.disposeAll()
  await sleep(300)
  check("revived process is reclaimed on dispose", allPids.every((pid) => !alive(pid)))
  retireBridge(generation)
  restore()
}

// ---------------------------------------------------------------------------
// 6. CodeBuddy profile: model metadata effort options, set_config_option switching,
//    codebuddy-shaped tool call + permission relay (allow and reject).
// ---------------------------------------------------------------------------
{
  const eventFile = freshFile("events-codebuddy-config.txt")
  const pidFile = freshFile("pids-codebuddy-config.txt")
  const restore = setEnv({
    FAKE_EVENTFILE: eventFile,
    FAKE_PIDFILE: pidFile,
    FAKE_CHILDPIDFILE: undefined,
    FAKE_STARTUP_FAIL: undefined,
    FAKE_SHAPE: undefined,
  })
  const { bridge, generation, logs } = makeBridge({ profile: CODEBUDDY_PROFILE })
  const changed = await bridge.refreshModels(true)
  const models = bridge.models
  check(
    "codebuddy discovery reads effortOptions from model metadata",
    changed &&
      models.length === 2 &&
      models[0].id === "cb-model-a" &&
      models[0].efforts.join(",") === "low,high" &&
      models[1].id === "cb-model-b" &&
      models[1].efforts.join(",") === "max" &&
      models[0].defaultEffort === "enabled",
    JSON.stringify(models),
  )
  check(
    "codebuddy catalog cached under its own key",
    Boolean(memory.get("cli-bridge/codebuddy-cli/catalog")) && memory.get("cli-bridge/codebuddy-cli/catalog")?.models?.[0]?.id === "cb-model-a",
    JSON.stringify([...memory.keys()]),
  )

  const plain = await runStream(generation, {
    sessionID: "cb-plain",
    text: "FAKE:echo cb-ready",
    profile: CODEBUDDY_PROFILE,
    model: "cb-model-b",
    effort: "max",
  })
  check("codebuddy plain turn answers", plain.text === "cb-ready" && plain.errors.length === 0, JSON.stringify(plain.errors))
  const events = readLines(eventFile)
  check("codebuddy switches model with session/set_config_option", events.includes("set_config model cb-model-b"), events.join(" | "))
  check("codebuddy switches effort with thought_level config", events.includes("set_config thought_level max"), events.join(" | "))
  check(
    "codebuddy session mapping uses its own storage key",
    Boolean(memory.get("cli-bridge/codebuddy-cli/session/cb-plain")) && !memory.get("cli-bridge/doubao-cli/session/cb-plain"),
    JSON.stringify([...memory.keys()].filter((key) => key.includes("session"))),
  )

  const next = await runStream(generation, {
    sessionID: "cb-plain",
    text: "FAKE:echo cb-second",
    profile: CODEBUDDY_PROFILE,
    model: "cb-model-b",
    effort: "high",
  })
  check("codebuddy second turn skips unchanged model switch", next.text === "cb-second" && readLines(eventFile).filter((line) => line === "set_config model cb-model-b").length === 1, readLines(eventFile).join(" | "))
  check("codebuddy second turn still switches a new effort", readLines(eventFile).includes("set_config thought_level high"), readLines(eventFile).join(" | "))

  await bridge.disposeAll()
  await sleep(300)
  const pids = [...new Set(readLines(pidFile).map(Number))]
  check("codebuddy processes are reclaimed on dispose", pids.length > 0 && pids.every((pid) => !alive(pid)), JSON.stringify({ pids: pids.map(alive), logs: logs.length }))
  retireBridge(generation)
  restore()
}

{
  const eventFile = freshFile("events-codebuddy-tool.txt")
  const restore = setEnv({ FAKE_EVENTFILE: eventFile, FAKE_PIDFILE: undefined, FAKE_CHILDPIDFILE: undefined, FAKE_STARTUP_FAIL: undefined, FAKE_SHAPE: undefined })
  let decision = "allowed"
  const asks = []
  const { bridge, generation } = makeBridge({
    profile: CODEBUDDY_PROFILE,
    assertPermission: async (input) => {
      asks.push(input)
      return decision
    },
  })
  await bridge.refreshModels(false)

  const allowed = await runStream(generation, {
    sessionID: "cb-tool-allow",
    text: "FAKE:cb-tool",
    profile: CODEBUDDY_PROFILE,
    model: "cb-model-a",
    effort: "low",
  })
  const calls = allowed.parts.filter((part) => part.type === "tool-call")
  const results = allowed.parts.filter((part) => part.type === "tool-result")
  const callInput = calls[0] ? JSON.parse(calls[0].input) : undefined
  check(
    "codebuddy tool card announced once with meta tool name and full args",
    calls.length === 1 &&
      calls[0].toolName === "codebuddy_bash" &&
      callInput?.title === "`echo cb-hello`" &&
      callInput?.kind === "execute" &&
      callInput?.rawInput?.command === "echo cb-hello",
    JSON.stringify(calls),
  )
  check(
    "codebuddy tool result reads rawOutput object text",
    results.length === 1 && results[0].result.includes("Stdout: cb-hello") && results[0].isError === false,
    JSON.stringify(results),
  )
  check("codebuddy turn text follows the tool card", allowed.text === "cb-hello-done" && allowed.errors.length === 0, JSON.stringify({ text: allowed.text, errors: allowed.errors }))
  check(
    "codebuddy permission relay uses dedicated action and meta tool name",
    asks.length === 1 && asks[0].action === "codebuddy-cli" && asks[0].metadata?.tool === "Bash" && asks[0].resources?.[0] === "echo cb-hello",
    JSON.stringify(asks),
  )
  const events = readLines(eventFile)
  check("codebuddy allow replies allow_once optionId allow", events.includes("perm-reply allow") && !events.some((line) => line.includes("allow_always")), events.join(" | "))

  decision = "denied"
  const denied = await runStream(generation, {
    sessionID: "cb-tool-deny",
    text: "FAKE:cb-tool",
    profile: CODEBUDDY_PROFILE,
    model: "cb-model-a",
  })
  const denyEvents = readLines(eventFile)
  const deniedResults = denied.parts.filter((part) => part.type === "tool-result")
  check("codebuddy deny replies reject_once optionId reject", denyEvents.includes("perm-reply reject"), denyEvents.join(" | "))
  check(
    "codebuddy denied turn ends cancelled and closes the card as an error",
    denied.finish?.finishReason?.raw === "cancelled" && denied.errors.length === 0 && deniedResults.length === 1 && deniedResults[0].isError === true,
    JSON.stringify({ finish: denied.finish, errors: denied.errors, results: deniedResults }),
  )
  const continued = await runStream(generation, {
    sessionID: "cb-tool-deny",
    text: "FAKE:echo after-cancel",
    profile: CODEBUDDY_PROFILE,
    model: "cb-model-a",
  })
  const afterDeny = readLines(eventFile).slice(denyEvents.length)
  check("codebuddy reloads the session after cancellation and answers the next prompt",
    afterDeny.some(line => line.startsWith("load ")) && continued.text === "after-cancel" && !continued.errors.length,
    afterDeny.join(" | "))

  await bridge.disposeAll()
  await sleep(200)
  retireBridge(generation)
  restore()
}

console.log(failures === 0 ? "STABILITY: ALL PASS" : `STABILITY: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
