import test from "node:test"
import assert from "node:assert/strict"
import { make, finishReason, EMPTY_USAGE } from "../src/convert.ts"
import { lastUserText, providerSettings, conversationSeed } from "../src/language-model.ts"
import {
  contentText,
  configValue,
  toolNameFor,
  toolCallInput,
  toolResultText,
  ToolEventTracker,
  selectPermissionOption,
  permissionAssertInput,
  PERMISSION_ACTION,
} from "../src/bridge.ts"
import { resolvePermissionMode, withLoginHint, unavailableModelText, UNAVAILABLE_MODEL_ID } from "../src/config.ts"
import { summarizeTitle, buildProviderEntries, needsCodeBuddyCheck, requireAsk } from "../src/index.ts"

test("only bridge CodeBuddy approvals in explicit ask sessions tighten allow; deny stays deny", () => {
  for (const [action, provider, initial, mode, expected] of [
    ["codebuddy-cli", "openchamber-cli-bridge", "allow", "ask", "ask"],
    ["codebuddy-cli", "openchamber-cli-bridge", "deny", "ask", "deny"],
    ["codebuddy-cli", "openchamber-cli-bridge", "ask", "ask", "ask"],
    ["codebuddy-cli", "openchamber-cli-bridge", "allow", "safety", "allow"],
    ["codebuddy-cli", "openchamber-cli-bridge", "allow", "auto", "allow"],
    ["codebuddy-cli", "openchamber-cli-bridge", "allow", undefined, "allow"],
    ["doubao-cli", "openchamber-cli-bridge", "allow", "ask", "allow"],
    ["codebuddy-cli", "other", "allow", "ask", "allow"],
  ]) {
    const event = { action, metadata: { provider }, effect: initial }
    if (needsCodeBuddyCheck(event)) requireAsk(event, { mode })
    assert.equal(event.effect, expected)
  }
})

test("converter streams text and reasoning blocks and finishes once", () => {
  const convert = make()
  const parts = [
    ...convert({ type: "reasoning", text: "think" }),
    ...convert({ type: "text", text: "hello" }),
    ...convert({ type: "text", text: " world" }),
    ...convert({ type: "finish", reason: "stop", raw: "end_turn" }),
    ...convert({ type: "text", text: "late" }),
  ]
  assert.deepEqual(
    parts.map((part) => part.type),
    [
      "reasoning-start",
      "reasoning-delta",
      "reasoning-end",
      "text-start",
      "text-delta",
      "text-delta",
      "text-end",
      "finish",
    ],
  )
  const finish = parts.at(-1)
  assert.deepEqual(finish.finishReason, { unified: "stop", raw: "end_turn" })
  assert.deepEqual(finish.usage, EMPTY_USAGE)
})

test("finishReason maps ACP stop reasons", () => {
  assert.equal(finishReason("end_turn"), "stop")
  assert.equal(finishReason("cancelled"), "stop")
  assert.equal(finishReason("max_tokens"), "length")
  assert.equal(finishReason("weird"), "other")
  assert.equal(finishReason(undefined), "other")
})

test("lastUserText picks the newest non-empty user text", () => {
  const prompt = [
    { role: "system", content: "sys" },
    { role: "user", content: [{ type: "text", text: "first" }] },
    { role: "assistant", content: [{ type: "text", text: "answer" }] },
    { role: "user", content: [{ type: "text", text: "  second  " }] },
  ]
  assert.equal(lastUserText(prompt), "second")
  assert.equal(lastUserText([{ role: "system", content: "sys" }]), "")
})

test("providerSettings reads effort and the last message id", () => {
  assert.deepEqual(providerSettings({ effort: "high", messages: ["m1", "m2"] }), { effort: "high", messageKey: "m2" })
  assert.deepEqual(providerSettings({ messages: [] }), {})
  assert.deepEqual(providerSettings(null), {})
})

test("contentText reads ACP content blocks", () => {
  assert.equal(contentText({ type: "text", text: "abc" }), "abc")
  assert.equal(contentText([{ type: "text", text: "a" }, { type: "image" }]), "a")
  assert.equal(contentText({ type: "image" }), "")
})

test("summarizeTitle derives a short title from the first user message", () => {
  const long = "x".repeat(100)
  const title = summarizeTitle([
    { role: "user", content: [{ type: "text", text: long }] },
    { role: "user", content: [{ type: "text", text: "later" }] },
  ])
  assert.equal(title, "x".repeat(57) + "...")
  assert.equal(summarizeTitle([{ role: "system", content: "only system" }]), undefined)
})

test("summarizeTitle unwraps OpenCode's title prompt wrapper", () => {
  const wrapped =
    "Here is the first message of the conversation: <message>只回复两个字：收到</message>"
  assert.equal(
    summarizeTitle([{ role: "user", content: [{ type: "text", text: wrapped }] }]),
    "只回复两个字：收到",
  )
  const conversation = "<conversation>\nOriginal request: 帮我看下这个项目\n\nRecent conversation: ...</conversation>"
  assert.equal(
    summarizeTitle([{ role: "user", content: [{ type: "text", text: conversation }] }]),
    "帮我看下这个项目",
  )
})

test("placeholder model explains the fix without spawning anything", async () => {
  const { DoubaoLanguageModel } = await import("../src/language-model.ts")
  const { PLACEHOLDER_MODEL_ID, PLACEHOLDER_TEXT } = await import("../src/config.ts")
  const model = new DoubaoLanguageModel(PLACEHOLDER_MODEL_ID)
  const { stream } = await model.doStream({ prompt: [], headers: {} })
  const parts = []
  for await (const part of stream) parts.push(part)
  const text = parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join("")
  assert.equal(text, PLACEHOLDER_TEXT)
  assert.equal(parts.at(-1).finishReason.unified, "stop")
})

test("buildProviderEntries publishes the provider name, effort variants and camelCase model entries", async () => {
  const entries = buildProviderEntries(
    [{ id: "seed-2-2-preview", name: "豆包 2.2 Turbo", efforts: ["low", "medium", "high"], defaultEffort: "high" }],
    "gen-1",
  )
  assert.equal(entries.info.id, "doubao-cli")
  assert.equal(entries.info.name, "豆包 CLI")
  assert.equal(entries.info.package, "aisdk:openchamber-cli-bridge")
  assert.equal(entries.models.length, 1)
  assert.equal(entries.models[0].id, "seed-2-2-preview")
  assert.equal(entries.models[0].name, "豆包 2.2 Turbo")
  assert.equal(entries.models[0].providerID, "doubao-cli")
  assert.deepEqual(entries.models[0].settings, { bridgeGeneration: "gen-1", effort: "high" })
  assert.deepEqual(
    entries.models[0].variants.map((variant) => ({ id: variant.id, effort: variant.settings?.effort })),
    [
      { id: "low", effort: "low" },
      { id: "medium", effort: "medium" },
      { id: "high", effort: "high" },
    ],
  )
  const bare = buildProviderEntries([{ id: "m", name: "M", efforts: [] }], "gen-2")
  assert.deepEqual(bare.models[0].settings, { bridgeGeneration: "gen-2" })
  assert.deepEqual(bare.models[0].variants, [])
})

test("conversationSeed renders earlier messages before the newest user message", () => {
  const prompt = [
    { role: "user", content: [{ type: "text", text: "我叫小明" }] },
    { role: "assistant", content: [{ type: "text", text: "你好小明" }, { type: "tool-call" }] },
    { role: "user", content: [{ type: "text", text: "我叫什么？" }] },
  ]
  const seed = conversationSeed(prompt)
  assert.match(seed, /\[用户\] 我叫小明/)
  assert.match(seed, /\[助手\] 你好小明/)
  assert.doesNotMatch(seed, /我叫什么/)
  // A first turn has nothing before it.
  assert.equal(conversationSeed([{ role: "user", content: [{ type: "text", text: "first" }] }]), undefined)
  // Long transcripts keep the most recent tail.
  const long = conversationSeed(
    [
      { role: "user", content: "a".repeat(200) },
      { role: "assistant", content: "b".repeat(200) },
      { role: "user", content: "now" },
    ],
    100,
  )
  assert.ok(long.length < 260)
  assert.match(long, /b{50,}/)
})

test("configValue reads a select option's current value", () => {
  const options = [
    { id: "model", currentValue: "seed-2-2-preview" },
    { id: "effort", currentValue: "high" },
    { id: "empty", currentValue: "" },
  ]
  assert.equal(configValue(options, "model"), "seed-2-2-preview")
  assert.equal(configValue(options, "effort"), "high")
  assert.equal(configValue(options, "empty"), undefined)
  assert.equal(configValue(options, "missing"), undefined)
  assert.equal(configValue(undefined, "model"), undefined)
})

test("converter closes the open text block before provider-executed tool cards", () => {
  const convert = make()
  const parts = [
    ...convert({ type: "text", text: "checking" }),
    ...convert({ type: "tool-call", id: "call-1", tool: "doubao_read", input: { title: "执行 PowerShell 命令", kind: "read" } }),
    ...convert({ type: "tool-result", id: "call-1", tool: "doubao_read", text: "hello", isError: false }),
    ...convert({ type: "text", text: " done" }),
    ...convert({ type: "finish", reason: "stop", raw: "end_turn" }),
  ]
  assert.deepEqual(
    parts.map((part) => part.type),
    ["text-start", "text-delta", "text-end", "tool-call", "tool-result", "text-start", "text-delta", "text-end", "finish"],
  )
  const call = parts.find((part) => part.type === "tool-call")
  assert.equal(call.toolCallId, "call-1")
  assert.equal(call.toolName, "doubao_read")
  assert.equal(call.providerExecuted, true)
  assert.deepEqual(JSON.parse(call.input), { title: "执行 PowerShell 命令", kind: "read" })
  const result = parts.find((part) => part.type === "tool-result")
  assert.equal(result.toolCallId, "call-1")
  assert.equal(result.toolName, "doubao_read")
  assert.equal(result.result, "hello")
  assert.equal(result.isError, false)
})

test("toolNameFor derives a stable name from the ACP kind", () => {
  assert.equal(toolNameFor("read"), "doubao_read")
  assert.equal(toolNameFor("execute"), "doubao_execute")
  assert.equal(toolNameFor("Web Fetch"), "doubao_web_fetch")
  assert.equal(toolNameFor(""), "doubao_tool")
  assert.equal(toolNameFor(undefined), "doubao_tool")
})

test("toolCallInput carries title, kind, locations and rawInput", () => {
  assert.deepEqual(toolCallInput({ title: "Write", kind: "edit", status: "pending" }), { title: "Write", kind: "edit" })
  const full = toolCallInput({
    title: "Write",
    kind: "edit",
    locations: [{ path: "a.txt" }],
    rawInput: { file_path: "a.txt" },
    status: "pending",
  })
  assert.deepEqual(full, { title: "Write", kind: "edit", locations: [{ path: "a.txt" }], rawInput: { file_path: "a.txt" } })
})

test("toolResultText reads nested ACP content blocks and falls back to rawOutput", () => {
  assert.equal(
    toolResultText({ content: [{ type: "content", content: { type: "text", text: "hello\r\n" } }] }),
    "hello",
  )
  assert.equal(
    toolResultText({ content: [{ type: "content", content: { type: "text", text: "a" } }, { type: "text", text: "b" }] }),
    "ab",
  )
  assert.equal(toolResultText({ rawOutput: "  raw only  " }), "raw only")
  assert.equal(toolResultText({ content: [{ type: "content", content: { type: "text", text: "x" } }], rawOutput: "dup" }), "x")
  assert.equal(toolResultText({}), "")
})

test("ToolEventTracker announces once, settles once and closes leftover calls as errors", () => {
  const events = []
  const tracker = new ToolEventTracker((event) => events.push(event))
  // First sight is an in-progress tool_call; title changes on the update must not re-announce.
  tracker.apply({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "read", title: "继续处理任务中", status: "in_progress" })
  tracker.apply({ sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "read", title: "执行命令", status: "in_progress" })
  tracker.apply({
    sessionUpdate: "tool_call_update",
    toolCallId: "t1",
    kind: "read",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "ok" } }],
  })
  // Duplicate terminal update is ignored.
  tracker.apply({ sessionUpdate: "tool_call_update", toolCallId: "t1", kind: "read", status: "completed", rawOutput: "again" })
  // First sight already terminal still reports its result.
  tracker.apply({ sessionUpdate: "tool_call_update", toolCallId: "t2", kind: "edit", title: "Write", status: "failed" })
  // Announced but never settled: settled as an error when the turn ends.
  tracker.apply({ sessionUpdate: "tool_call", toolCallId: "t3", kind: "execute", title: "Bash", status: "pending" })
  tracker.settleRemaining("工具调用未返回结果即结束")
  assert.deepEqual(
    events.map((event) => `${event.type}:${event.id}`),
    ["tool-call:t1", "tool-result:t1", "tool-call:t2", "tool-result:t2", "tool-call:t3", "tool-result:t3"],
  )
  assert.equal(events[0].tool, "doubao_read")
  assert.equal(events[0].input.title, "继续处理任务中")
  assert.equal(events[1].text, "ok")
  assert.equal(events[1].isError, false)
  assert.equal(events[3].tool, "doubao_edit")
  assert.equal(events[3].isError, true)
  assert.equal(events[5].isError, true)
  assert.equal(events[5].text, "工具调用未返回结果即结束")
  assert.equal(tracker.callCount, 3)
  assert.equal(tracker.trace.length, 6)
})

test("selectPermissionOption grants only allow_once and prefers plain reject", () => {
  const bashOptions = [
    { optionId: "allow_once", kind: "allow_once" },
    { optionId: "reject", kind: "reject_once" },
    { optionId: "reject_and_stop", kind: "reject_once" },
  ]
  assert.deepEqual(selectPermissionOption(bashOptions, "allowed"), { optionId: "allow_once" })
  assert.deepEqual(selectPermissionOption(bashOptions, "denied"), { optionId: "reject" })
  // Never picks an always-grant, even if it is the only allow option.
  const alwaysOnly = [{ optionId: "allow_always", kind: "allow_always" }, { optionId: "reject_once", kind: "reject_once" }]
  assert.equal(selectPermissionOption(alwaysOnly, "allowed"), "cancelled")
  assert.deepEqual(selectPermissionOption(alwaysOnly, "denied"), { optionId: "reject_once" })
  // reject_and_stop only as the last resort.
  assert.deepEqual(selectPermissionOption([{ optionId: "reject_and_stop", kind: "reject_once" }], "denied"), { optionId: "reject_and_stop" })
  assert.equal(selectPermissionOption([], "denied"), "cancelled")
  assert.equal(selectPermissionOption(undefined, "allowed"), "cancelled")
})

test("permissionAssertInput maps CLI asks to the dedicated action and resources", () => {
  const bash = permissionAssertInput(
    {
      sessionId: "s1",
      toolCall: { toolCallId: "c1", title: "Bash", kind: "execute", locations: [] },
      options: [],
    },
    "oc-session",
  )
  assert.equal(bash.sessionID, "oc-session")
  assert.equal(bash.action, PERMISSION_ACTION)
  assert.deepEqual(bash.resources, ["Bash"])
  assert.equal(bash.metadata.tool, "Bash")
  assert.equal(bash.metadata.kind, "execute")
  assert.equal(bash.metadata.toolCallId, "c1")
  assert.equal(bash.metadata.input, undefined)

  const write = permissionAssertInput(
    {
      sessionId: "s1",
      toolCall: {
        toolCallId: "c2",
        title: "Write",
        kind: "edit",
        locations: [{ path: "D:\work\a.txt" }],
        rawInput: { file_path: "D:\work\a.txt", content: "x".repeat(5000) },
      },
    },
    "oc-session",
  )
  assert.deepEqual(write.resources, ["D:\work\a.txt"])
  assert.equal(write.metadata.tool, "Write")
  assert.ok(String(write.metadata.input).length <= 2001)
  assert.ok(String(write.metadata.input).startsWith("{\"file_path\""))

  const rawOnly = permissionAssertInput(
    { sessionId: "s1", toolCall: { toolCallId: "c3", title: "Bash", kind: "execute", rawInput: { command: "rm -rf build" } } },
    "oc-session",
  )
  assert.deepEqual(rawOnly.resources, ["rm -rf build"])
})

test("resolvePermissionMode accepts only ask_risky and ask_always", () => {
  assert.deepEqual(resolvePermissionMode({}), { mode: "ask_risky" })
  assert.deepEqual(resolvePermissionMode({ CLI_BRIDGE_PERMISSION_MODE: "ask_always" }), { mode: "ask_always" })
  assert.deepEqual(resolvePermissionMode({ CLI_BRIDGE_PERMISSION_MODE: "always_allow" }), {
    mode: "ask_risky",
    rejected: "always_allow",
  })
  assert.deepEqual(resolvePermissionMode({ CLI_BRIDGE_PERMISSION_MODE: " " }), { mode: "ask_risky" })
})

test("withLoginHint adds a doubao login hint only to auth-like errors and only once", () => {
  const hinted = withLoginHint("401 Unauthorized: token expired")
  assert.match(hinted, /401 Unauthorized: token expired/)
  assert.match(hinted, /doubao login/)
  assert.match(hinted, /doubao auth status/)
  const chinese = withLoginHint("豆包 CLI 进程已退出（code=1）：登录已过期")
  assert.match(chinese, /doubao login/)
  // Already actionable CLI message: left untouched.
  const already = "Error: 未登录，请运行 doubao login"
  assert.equal(withLoginHint(already), already)
  // Unrelated failures are not rewritten.
  assert.equal(withLoginHint("豆包 CLI 请求超时：session/prompt"), "豆包 CLI 请求超时：session/prompt")
  assert.equal(withLoginHint("selected permission mode unavailable"), "selected permission mode unavailable")
})

test("the unavailable-models placeholder explains how to restore login", async () => {
  assert.match(unavailableModelText(), /doubao login/)
  assert.match(unavailableModelText("401 Unauthorized"), /最近一次错误：401 Unauthorized/)
  const { DoubaoLanguageModel } = await import("../src/language-model.ts")
  const model = new DoubaoLanguageModel(UNAVAILABLE_MODEL_ID)
  const { stream } = await model.doStream({ prompt: [], headers: {} })
  const parts = []
  for await (const part of stream) parts.push(part)
  const text = parts.filter((p) => p.type === "text-delta").map((p) => p.delta).join("")
  assert.match(text, /doubao login/)
  assert.match(text, /\/doubao-refresh-models/)
  assert.equal(parts.at(-1).finishReason.unified, "stop")
})

test("toolNameFor accepts a provider prefix", () => {
  assert.equal(toolNameFor("Bash", "codebuddy_"), "codebuddy_bash")
  assert.equal(toolNameFor("Edit", "codebuddy_"), "codebuddy_edit")
  assert.equal(toolNameFor("", "codebuddy_"), "codebuddy_tool")
})

test("CodeBuddy profile names tools from _meta and keeps only safe permission modes", async () => {
  const { CODEBUDDY_PROFILE } = await import("../src/profiles.ts")
  const { resolvePermissionModeFor } = await import("../src/config.ts")
  assert.equal(CODEBUDDY_PROFILE.toolName({ _meta: { "codebuddy.ai/toolName": "Bash" } }), "Bash")
  assert.equal(CODEBUDDY_PROFILE.toolName({ _meta: { "codebuddy.ai/toolName": "Read" } }), "Read")
  assert.equal(CODEBUDDY_PROFILE.toolName({ _meta: {} }), undefined)
  assert.equal(CODEBUDDY_PROFILE.toolName({}), undefined)
  const allowed = CODEBUDDY_PROFILE.allowedPermissionModes
  assert.equal(resolvePermissionModeFor(allowed, "default", "X", {}).mode, "default")
  assert.equal(resolvePermissionModeFor(allowed, "default", "X", { X: "plan" }).mode, "plan")
  assert.deepEqual(resolvePermissionModeFor(allowed, "default", "X", { X: "bypassPermissions" }), {
    mode: "default",
    rejected: "bypassPermissions",
  })
})

test("ACP reverse permission request cannot resolve a prompt with the same numeric ID", async () => {
  const { AcpClient } = await import("../src/acp.ts")
  const client = new AcpClient({})
  const replies = []
  client.write = message => replies.push(message)
  const prompt = new Promise(resolve => client.pending.set(1, { resolve }))
  client.onMessage({ id: 1, method: "session/request_permission", params: { options: [] } })
  assert.equal(replies.length, 1)
  assert.equal(client.pending.has(1), true)
  client.onMessage({ id: 1, result: { stopReason: "end_turn" } })
  assert.equal((await prompt).stopReason, "end_turn")
})

test("CodeBuddy tool tracker waits for pending args, uses the meta tool name and reads object rawOutput", async () => {
  const { CODEBUDDY_PROFILE } = await import("../src/profiles.ts")
  const events = []
  const tracker = new ToolEventTracker((event) => events.push(event), {
    prefix: CODEBUDDY_PROFILE.toolPrefix,
    announceInProgress: CODEBUDDY_PROFILE.announceInProgress,
    toolName: CODEBUDDY_PROFILE.toolName,
  })
  tracker.apply({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "Bash",
    kind: "other",
    input: {},
    rawInput: {},
    _meta: { "codebuddy.ai/toolName": "Bash" },
    status: "in_progress",
  })
  tracker.apply({ sessionUpdate: "tool_call_update", toolCallId: "c1", rawInput: {} })
  tracker.apply({ sessionUpdate: "tool_call_update", toolCallId: "c1", rawInput: { command: "ec" } })
  assert.equal(events.length, 0)
  tracker.apply({
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "`echo cb-hello`",
    kind: "execute",
    rawInput: { command: "echo cb-hello", description: "Echo" },
    _meta: { "codebuddy.ai/toolName": "Bash" },
    status: "pending",
  })
  assert.equal(events.length, 1)
  assert.equal(events[0].type, "tool-call")
  assert.equal(events[0].id, "c1")
  assert.equal(events[0].tool, "codebuddy_bash")
  assert.equal(events[0].input.title, "`echo cb-hello`")
  assert.equal(events[0].input.kind, "execute")
  assert.equal(events[0].input.rawInput.command, "echo cb-hello")
  // A duplicate tool_call for the same id (in_progress again) must not re-announce.
  tracker.apply({ sessionUpdate: "tool_call", toolCallId: "c1", status: "in_progress" })
  assert.equal(events.length, 1)
  tracker.apply({
    sessionUpdate: "tool_call_update",
    toolCallId: "c1",
    status: "completed",
    rawOutput: { type: "text", text: "Stdout: cb-hello\n\nStderr: (empty)\nExit Code: 0" },
  })
  assert.equal(events.length, 2)
  assert.equal(events[1].type, "tool-result")
  assert.equal(events[1].tool, "codebuddy_bash")
  assert.match(events[1].text, /Stdout: cb-hello/)
  assert.equal(events[1].isError, false)
  // Duplicate terminal update ignored.
  tracker.apply({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", rawOutput: "again" })
  assert.equal(events.length, 2)
  // A progress placeholder that never receives args leaves no orphan card.
  tracker.apply({
    sessionUpdate: "tool_call",
    toolCallId: "c2",
    title: "Read",
    kind: "other",
    rawInput: {},
    _meta: { "codebuddy.ai/toolName": "Read" },
    status: "in_progress",
  })
  tracker.settleRemaining("工具调用未返回结果即结束")
  assert.equal(events.length, 2)
  assert.equal(tracker.callCount, 1)
  assert.equal(tracker.trace.length, 2)
})

test("toolResultText reads object rawOutput text", () => {
  assert.equal(toolResultText({ rawOutput: { type: "text", text: "  Stdout: ok  " } }), "Stdout: ok")
  assert.equal(toolResultText({ rawOutput: { type: "other", value: 1 } }), '{"type":"other","value":1}')
  assert.equal(toolResultText({ content: [{ type: "text", text: "x" }], rawOutput: { text: "dup" } }), "x")
})

test("permissionAssertInput accepts a provider action and meta tool resolver", async () => {
  const { CODEBUDDY_PROFILE } = await import("../src/profiles.ts")
  const cb = permissionAssertInput(
    {
      sessionId: "s1",
      toolCall: {
        toolCallId: "t1",
        rawInput: { command: "echo cb-hello", description: "Echo" },
        _meta: { "codebuddy.ai/toolName": "Bash" },
      },
      options: [],
    },
    "oc-session",
    CODEBUDDY_PROFILE.permissionAction,
    (call) => CODEBUDDY_PROFILE.toolName(call),
  )
  assert.equal(cb.action, "codebuddy-cli")
  assert.equal(cb.metadata.tool, "Bash")
  assert.equal(cb.metadata.toolName, "Bash")
  assert.deepEqual(cb.resources, ["echo cb-hello"])
  assert.match(cb.metadata.input, /echo cb-hello/)
})

test("CodeBuddy placeholder models explain the CLI login fix", async () => {
  const { CODEBUDDY_PROFILE } = await import("../src/profiles.ts")
  const { CliLanguageModel } = await import("../src/language-model.ts")
  for (const id of [CODEBUDDY_PROFILE.missingModel.id, CODEBUDDY_PROFILE.unavailableModel.id]) {
    const model = new CliLanguageModel(CODEBUDDY_PROFILE, id)
    assert.equal(model.provider, "codebuddy-cli")
    const { stream } = await model.doStream({ prompt: [], headers: {} })
    let text = ""
    for await (const part of stream) if (part.type === "text-delta") text += part.delta
    assert.match(text, /CodeBuddy CLI/)
    assert.doesNotMatch(text, /--version` 检查登录状态/)
    assert.match(text, /codebuddy/)
    assert.match(text, /\/login/)
    assert.equal(/\/codebuddy-refresh-models/.test(text), id === CODEBUDDY_PROFILE.unavailableModel.id)
  }
})

test("buildProviderEntries publishes the CodeBuddy provider under its own id", async () => {
  const { CODEBUDDY_PROFILE } = await import("../src/profiles.ts")
  const entries = buildProviderEntries(
    [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", efforts: ["low", "high", "max"], defaultEffort: "enabled" }],
    "gen-1",
    CODEBUDDY_PROFILE,
  )
  assert.equal(entries.info.id, "codebuddy-cli")
  assert.equal(entries.info.name, "CodeBuddy CLI")
  assert.equal(entries.models[0].providerID, "codebuddy-cli")
  assert.deepEqual(entries.models[0].settings, { bridgeGeneration: "gen-1", effort: "enabled" })
  assert.deepEqual(entries.models[0].variants.map((variant) => variant.id), ["low", "high", "max"])
})

test("CodeBuddy credits accept bare multipliers and never infer free from missing data", async () => {
  const { codeBuddyModelName } = await import("../src/bridge.ts")
  assert.equal(codeBuddyModelName("M", "x0.53"), "M · 积分 ×0.53")
  assert.equal(codeBuddyModelName("M", "x0.10 credits"), "M · 积分 ×0.10")
  for (const value of [undefined, null, "", "x0.00 credits pending", "x-1", "free"]) {
    assert.equal(codeBuddyModelName("M", value), "M")
  }
})

test("discoverModels reads CodeBuddy effort options from model metadata", async () => {
  const path = await import("node:path")
  const { fileURLToPath } = await import("node:url")
  const { discoverModels } = await import("../src/bridge.ts")
  const { CODEBUDDY_PROFILE } = await import("../src/profiles.ts")
  const fakeScript = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-acp.mjs")
  const found = await discoverModels({ node: process.execPath, script: fakeScript }, process.cwd(), CODEBUDDY_PROFILE)
  const published = buildProviderEntries(found.models, "gen-credits", CODEBUDDY_PROFILE)
  assert.deepEqual(published.models.map(({ id, name }) => [id, name]), [
    ["cb-model-a", "Hy4.1 flash · 免费"],
    ["cb-model-b", "Hy4.1 flash · 积分 ×0.03"],
  ])
  assert.deepEqual(
    found.models.map((model) => ({ id: model.id, efforts: model.efforts, defaultEffort: model.defaultEffort })),
    [
      { id: "cb-model-a", efforts: ["low", "high"], defaultEffort: "enabled" },
      { id: "cb-model-b", efforts: ["max"], defaultEffort: "enabled" },
    ],
  )
})
