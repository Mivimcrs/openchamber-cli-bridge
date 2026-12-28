// Session bridge: maps OpenCode sessions onto `doubao acp serve` processes and turns.
//
// v0.2 invariants:
// - One ACP child process per OpenCode session (isolation by construction).
// - The OpenCode session id ↔ ACP session id mapping is persisted, so a new child
//   process (plugin reload, service restart) reopens the same CLI conversation with
//   `session/load` instead of losing multi-turn context.
// - Turns on one session are serialized; a turn whose OpenCode message id already
//   completed replays its cached result instead of executing the CLI a second time.
// - The selected model and reasoning effort are applied before every prompt and the
//   CLI's reported `currentValue` is checked against them.
// - Nothing here reads, stores or forwards the CLI's login credentials.

import { AcpClient, type AcpConfigOption, type AcpAgentInfo, type AcpPermissionOption, type AcpPermissionParams, type AcpPermissionReply, type AcpPermissionToolCall } from "./acp.ts"
import { finishReason, type TurnEvent } from "./convert.ts"
import { CODEBUDDY_PROVIDER_ID, DOUBAO_PROFILE, type ProviderProfile } from "./profiles.ts"
import { resolvePermissionModeFor } from "./config.ts"
import type { Runtime } from "./runtime.ts"

export interface DiscoveredModel {
  readonly id: string
  readonly name: string
  /** Reasoning effort values this model accepts, in the CLI's own order. */
  readonly efforts: readonly string[]
  /** The effort value the CLI selects by default for this model. */
  readonly defaultEffort?: string
}

export interface CatalogRow {
  readonly v: 2
  readonly creditLabels?: true
  readonly fetched: number
  readonly script: string
  readonly version?: string
  readonly models: readonly DiscoveredModel[]
}

export interface ToolTraceEntry {
  readonly kind: "call" | "result"
  readonly id: string
  readonly tool: string
  readonly input?: unknown
  readonly text?: string
  readonly isError?: boolean
}

export interface TurnResult {
  readonly text: string
  readonly reasoning: string
  readonly stopReason: string
  readonly toolEvents: number
  readonly toolTrace: ReadonlyArray<ToolTraceEntry>
}

/** What one CLI approval ask becomes in OpenCode's permission domain. */
export interface PermissionAssertInput {
  readonly sessionID: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly metadata?: Record<string, unknown>
}

export type PermissionDecision = "allowed" | "denied" | "rejected" | "interrupted"

export interface RunTurnInput {
  readonly sessionID: string
  readonly messageKey?: string
  readonly model: string
  readonly effort?: string
  readonly text: string
  /** Plain-text transcript of earlier messages, used only when a CLI session is created fresh. */
  readonly historySeed?: string
  readonly signal: AbortSignal
  readonly emit: (event: TurnEvent) => void
}

export interface BridgeOptions {
  readonly runtime?: Runtime
  readonly runtimeError?: string
  /** Which official CLI this manager serves; defaults to Doubao (v0.4 behaviour). */
  readonly profile?: ProviderProfile
  readonly directory: string
  readonly directoryOf: (sessionID: string) => Promise<string>
  readonly storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    remove(key: string): Promise<void>
  }
  readonly log?: (message: string) => void
  /** The CLI permission mode; defaults to the profile's env override or its default mode. */
  readonly permissionMode?: string
  /**
   * Relay one CLI approval ask to the host's permission prompt (OpenCode's
   * `ctx.permission.assert`). Absent in tests/harness without a host: asks are declined.
   */
  readonly assertPermission?: (input: PermissionAssertInput, signal: AbortSignal) => Promise<PermissionDecision>
}

const CATALOG_VERSION = 2
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000
const MAX_CACHED_RESULTS = 50
/** How long a cancelled turn may take to settle before the CLI process tree is killed. */
const CANCEL_GRACE_MS = 8_000
/** Doubao's dedicated OpenCode permission action (CodeBuddy uses its own profile action). */
export const PERMISSION_ACTION = "doubao-cli"
const METADATA_INPUT_LIMIT = 2000
const RESOURCE_FIELDS = ["file_path", "path", "filePath", "command", "cmd", "url", "query", "pattern"] as const
const TERMINAL_TOOL_STATUS = new Set(["completed", "failed"])

interface StoredSession {
  readonly v: 1
  readonly acpSessionId: string
  readonly cwd: string
  readonly updated: number
}

/** Read one select config option's current value from a configOptions array. */
export function configValue(options: readonly AcpConfigOption[] | undefined, id: string): string | undefined {
  const value = options?.find((option) => option.id === id)?.currentValue
  return typeof value === "string" && value.length > 0 ? value : undefined
}

export function codeBuddyModelName(name: string, credits: unknown): string {
  if (typeof credits !== "string") return name
  const rate = /^[x×](\d+(?:\.\d+)?)(?:\s+credits?)?$/i.exec(credits.trim())?.[1]
  if (!rate) return name
  return `${name} · ${/^0+(?:\.0+)?$/.test(rate) ? "免费" : `积分 ×${rate}`}`
}

/**
 * Ask the installed CLI which models the account currently offers, and which reasoning
 * effort levels each model accepts. The CLI reports effort options per selected model
 * (they differ: 3 to 5 levels), so every model is selected once on a throwaway session.
 */
export async function discoverModels(
  runtime: Runtime,
  cwd: string,
  profile: ProviderProfile = DOUBAO_PROFILE,
): Promise<{ models: DiscoveredModel[]; agent?: AcpAgentInfo }> {
  let latest: readonly AcpConfigOption[] = []
  const acp = new AcpClient({
    runtime,
    cwd,
    profile,
    onUpdate: (_sessionId, update) => {
      if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
        latest = update.configOptions as AcpConfigOption[]
      }
    },
  })
  try {
    const agent = await acp.start()
    const session = await acp.newSession(cwd)
    const configOptions = session.configOptions ?? []
    const modelOption = configOptions.find((option) => option.id === profile.modelConfigId)
    const models: DiscoveredModel[] = []

    if (profile.effortFromModelMeta) {
      // CodeBuddy lists every model with its effort options on the model option itself.
      for (const option of modelOption?.options ?? []) {
        const id = typeof option.value === "string" ? option.value : ""
        if (!id) continue
        const name = typeof option.name === "string" && option.name.length > 0 ? option.name : id
        const rawEfforts = option._meta?.effortOptions
        const efforts = Array.isArray(rawEfforts)
          ? rawEfforts
              .map((entry) => (entry && typeof entry === "object" && typeof (entry as { value?: unknown }).value === "string" ? String((entry as { value?: string }).value) : ""))
              .filter((value) => value.length > 0)
          : []
        models.push({ id, name: codeBuddyModelName(name, option._meta?.credits), efforts, defaultEffort: "enabled" })
      }
      return { models, agent }
    }

    const initialEffort = configOptions.find((option) => option.id === profile.effortConfigId)
    const currentModel = modelOption?.currentValue
    for (const option of modelOption?.options ?? []) {
      const id = typeof option.value === "string" ? option.value : ""
      if (!id) continue
      const name = typeof option.name === "string" && option.name.length > 0 ? option.name : id
      let effort: AcpConfigOption | undefined = id === currentModel ? initialEffort : undefined
      if (effort === undefined) {
        latest = []
        try {
          await acp.setModel(session.sessionId, id)
        } catch {
          // A model the CLI refuses to select stays listed, just without effort variants.
          models.push({ id, name, efforts: [] })
          continue
        }
        // The CLI emits `config_option_update` before answering `session/set_model`.
        if (latest.length === 0) await new Promise((resolve) => setTimeout(resolve, 150))
        effort = latest.find((entry) => entry.id === profile.effortConfigId)
      }
      const efforts = (effort?.options ?? [])
        .map((entry) => (typeof entry.value === "string" ? entry.value : ""))
        .filter((value) => value.length > 0)
      const defaultEffort =
        typeof effort?.currentValue === "string" && effort.currentValue.length > 0 ? effort.currentValue : undefined
      models.push({ id, name, efforts, ...(defaultEffort === undefined ? {} : { defaultEffort }) })
    }
    return { models, agent }
  } finally {
    await acp.dispose()
  }
}

/**
 * Catalog state shared by every plugin activation in this server process. OpenCode
 * activates a plugin once per location; without sharing, every activation would spawn
 * its own discovery child and publish its own copy. One discovery serves all of them.
 */
interface SharedCatalog {
  models: DiscoveredModel[]
  fetched: number
  loaded: boolean
  announced: boolean
  /** Last discovery error, kept so the placeholder model can explain the fix. */
  discoveryError?: string
  announcedFailure: boolean
  inflight?: Promise<boolean>
  readonly listeners: Set<() => void>
}

const sharedCatalogs = new Map<string, SharedCatalog>()

function sharedFor(key: string): SharedCatalog {
  let shared = sharedCatalogs.get(key)
  if (!shared) {
    shared = { models: [], fetched: 0, loaded: false, announced: false, announcedFailure: false, listeners: new Set() }
    sharedCatalogs.set(key, shared)
  }
  return shared
}

function validModel(model: unknown): model is DiscoveredModel {
  if (!model || typeof model !== "object") return false
  const candidate = model as Partial<DiscoveredModel>
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.name === "string" &&
    Array.isArray(candidate.efforts) &&
    candidate.efforts.every((value) => typeof value === "string")
  )
}

interface ActiveTurn {
  readonly sessionID: string
  readonly signal: AbortSignal
  readonly cancel: (reason: string) => void
}

interface SessionState {
  cwd?: string
  acp?: AcpClient
  acpSessionId?: string
  chain: Promise<void>
  results: Map<string, TurnResult>
  resultOrder: string[]
  model?: string
  effort?: string
  turnSink?: (update: Record<string, unknown>) => void
  activeTurn?: ActiveTurn
  /** True until the first turn after a CLI session was created fresh (not resumed). */
  freshSession?: boolean
}

export class BridgeManager {
  private readonly options: BridgeOptions
  private readonly profile: ProviderProfile
  private readonly sessions = new Map<string, SessionState>()
  private readonly shared: SharedCatalog
  private readonly permissionMode: string

  constructor(options: BridgeOptions) {
    this.options = options
    this.profile = options.profile ?? DOUBAO_PROFILE
    const envMode = resolvePermissionModeFor(
      this.profile.allowedPermissionModes,
      this.profile.defaultPermissionMode,
      this.profile.permissionModeEnv,
    )
    this.permissionMode = options.permissionMode ?? envMode.mode
    if (options.permissionMode === undefined && envMode.rejected !== undefined) {
      this.log(`ignoring unsupported ${this.profile.permissionModeEnv}=${envMode.rejected}; using ${envMode.mode}`)
    }
    this.shared = sharedFor(`${this.profile.id}|${options.runtime?.script ?? "(no-runtime)"}`)
  }

  /** Subscribe to catalog changes that require the provider to be republished. */
  onCatalogChanged(listener: () => void): () => void {
    this.shared.listeners.add(listener)
    return () => {
      this.shared.listeners.delete(listener)
    }
  }

  private log(message: string): void {
    this.options.log?.(message)
  }

  /** Models to publish for the provider right now. */
  get models(): readonly DiscoveredModel[] {
    if (!this.options.runtime) {
      return [{ id: this.profile.missingModel.id, name: this.profile.missingModel.name, efforts: [] }]
    }
    if (this.shared.models.length > 0) return this.shared.models
    // The CLI exists but no catalog could be fetched (e.g. login expired): publish one
    // placeholder so the failure and its fix are visible in the model picker.
    if (this.shared.discoveryError !== undefined) {
      return [{ id: this.profile.unavailableModel.id, name: this.profile.unavailableModel.name, efforts: [] }]
    }
    return []
  }

  /** Ask the provider to rebuild from the current `models` (placeholder or catalog). */
  private announce(): void {
    for (const listener of [...this.shared.listeners]) {
      try {
        listener()
      } catch {
        // a disposed activation must not block the rest
      }
    }
  }

  get catalogStatus() {
    const error = this.shared.discoveryError
    return {
      count: this.shared.models.length,
      fetched: this.shared.fetched,
      error: !this.options.runtime ? "未找到 CLI 或 Node" : error === undefined ? "" :
        /401|authentication required|登录/i.test(error) ? "需要在官方 CLI 登录" : "模型发现失败",
    }
  }

  /** Load the cached catalog written by a previous activation, if it belongs to this CLI. */
  async loadCache(): Promise<void> {
    const runtime = this.options.runtime
    if (!runtime || this.shared.loaded) return
    this.shared.loaded = true
    try {
      const row = (await this.options.storage.get(this.profile.catalogKey)) as CatalogRow | undefined
      if (!row || row.v !== CATALOG_VERSION || row.script !== runtime.script || !Array.isArray(row.models)) return
      this.shared.models = row.models.filter(validModel)
      // Keep the old catalog available offline, but refresh unlabeled CodeBuddy rows immediately.
      const needsLabels = this.profile.id === "codebuddy-cli" && row.creditLabels !== true
      this.shared.fetched = !needsLabels && typeof row.fetched === "number" ? row.fetched : 0
      if (this.shared.models.length > 0) {
        this.shared.announced = true
        this.shared.discoveryError = undefined
        this.shared.announcedFailure = false
      }
    } catch (error) {
      this.log(`loadCache failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  /**
   * Discover models from the CLI, once per process. Returns whether the published list
   * changed. A fresh cache skips discovery unless `force` is set. Listeners (every
   * activation) are notified when a first catalog arrives or the list changed.
   */
  async refreshModels(force = false): Promise<boolean> {
    const runtime = this.options.runtime
    if (!runtime) return false
    const shared = this.shared
    if (!force && shared.models.length > 0 && Date.now() - shared.fetched < CATALOG_TTL_MS) return false
    if (shared.inflight) return shared.inflight
    const started = (async () => {
      let found: Awaited<ReturnType<typeof discoverModels>>
      try {
        found = await discoverModels(runtime, this.options.directory, this.profile)
      } catch (error) {
        const message = String((error as Error)?.message ?? error)
        shared.discoveryError = message
        this.log(`model discovery failed: ${message}`)
        // With no cache to fall back on, republish once so the placeholder model appears.
        if (shared.models.length === 0 && !shared.announcedFailure) {
          shared.announcedFailure = true
          this.announce()
        }
        return false
      }
      if (found.models.length === 0) {
        shared.discoveryError = `${this.profile.toolLabel} 未返回任何模型`
        this.log("model discovery returned no models")
        if (shared.models.length === 0 && !shared.announcedFailure) {
          shared.announcedFailure = true
          this.announce()
        }
        return false
      }
      shared.discoveryError = undefined
      shared.announcedFailure = false
      const changed = JSON.stringify(found.models) !== JSON.stringify(shared.models)
      shared.models = found.models
      shared.fetched = Date.now()
      const shouldAnnounce = changed || !shared.announced
      shared.announced = true
      const row: CatalogRow = {
        v: CATALOG_VERSION,
        ...(this.profile.id === "codebuddy-cli" ? { creditLabels: true } : {}),
        fetched: shared.fetched,
        script: runtime.script,
        ...(found.agent?.version === undefined ? {} : { version: found.agent.version }),
        models: shared.models,
      }
      try {
        await this.options.storage.set(this.profile.catalogKey, row as unknown as never)
      } catch (error) {
        this.log(`catalog cache write failed: ${String((error as Error)?.message ?? error)}`)
      }
      this.log(`models refreshed: ${shared.models.length} model(s)`)
      if (shouldAnnounce) this.announce()
      return changed
    })()
    shared.inflight = started.finally(() => {
      shared.inflight = undefined
    })
    return shared.inflight
  }

  hasSession(sessionID: string): boolean {
    return this.sessions.has(sessionID)
  }

  /** Ask the CLI to cancel the session's active turn, if it has one. */
  cancel(sessionID: string, reason = "cancelled by host"): void {
    const state = this.sessions.get(sessionID)
    if (!state?.acp || !state.acpSessionId) return
    if (state.activeTurn) {
      state.activeTurn.cancel(reason)
      return
    }
    this.log(`cancelling session ${sessionID}: ${reason}`)
    state.acp.cancel(state.acpSessionId)
  }

  /** The OpenCode session moved to another directory: drop the old-cwd child process. */
  async handleMoved(sessionID: string): Promise<void> {
    const state = this.sessions.get(sessionID)
    if (!state) return
    this.log(`session moved: ${sessionID}`)
    await this.disposeStateAcp(state)
    state.cwd = undefined
  }

  private stateFor(sessionID: string): SessionState {
    let state = this.sessions.get(sessionID)
    if (!state) {
      state = { chain: Promise.resolve(), results: new Map(), resultOrder: [] }
      this.sessions.set(sessionID, state)
    }
    return state
  }

  /** Run one turn, serialized on the OpenCode session, deduplicated by message id. */
  async runTurn(input: RunTurnInput): Promise<TurnResult> {
    const state = this.stateFor(input.sessionID)
    const task = state.chain.then(() => this.doTurn(state, input))
    state.chain = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  private async doTurn(state: SessionState, input: RunTurnInput): Promise<TurnResult> {
    const key = input.messageKey
    if (key !== undefined && state.results.has(key)) {
      const cached = state.results.get(key)!
      this.log(`duplicate request for message ${key} suppressed; replaying cached result`)
      replayResult(cached, input.emit)
      return cached
    }
    if (!this.options.runtime) {
      throw new Error(this.options.runtimeError ?? `${this.profile.toolLabel} 不可用`)
    }
    const cwd = await this.options.directoryOf(input.sessionID)
    if (state.cwd !== undefined && state.cwd !== cwd) {
      this.log(`session directory changed: ${state.cwd} -> ${cwd}`)
      await this.disposeStateAcp(state)
    }
    state.cwd = cwd
    await this.ensureAcp(input.sessionID, state, cwd)
    const result = await this.executeTurn(state, input)
    // A stopped turn's partial output is not cached: a retry of the same message must run again.
    if (key !== undefined && result.stopReason !== "cancelled") {
      state.results.set(key, result)
      state.resultOrder.push(key)
      while (state.resultOrder.length > MAX_CACHED_RESULTS) {
        const oldest = state.resultOrder.shift()
        if (oldest !== undefined) state.results.delete(oldest)
      }
    }
    return result
  }

  private applyConfig(state: SessionState, configOptions: readonly AcpConfigOption[] | undefined): void {
    const model = configValue(configOptions, this.profile.modelConfigId)
    if (model !== undefined) state.model = model
    const effort = configValue(configOptions, this.profile.effortConfigId)
    if (effort !== undefined) state.effort = effort
  }

  private onUpdate(state: SessionState, acpSessionId: string, update: Record<string, unknown>): void {
    if (state.acpSessionId !== acpSessionId) return
    if (update.sessionUpdate === "config_option_update") {
      const configOptions = Array.isArray(update.configOptions) ? (update.configOptions as AcpConfigOption[]) : []
      this.applyConfig(state, configOptions)
    }
    state.turnSink?.(update)
  }

  private async readStoredSession(sessionID: string): Promise<StoredSession | undefined> {
    try {
      const row = (await this.options.storage.get(this.sessionKey(sessionID))) as StoredSession | undefined
      if (!row || row.v !== 1 || typeof row.acpSessionId !== "string" || typeof row.cwd !== "string") return undefined
      return row
    } catch {
      return undefined
    }
  }

  private sessionKey(sessionID: string): string {
    return `${this.profile.sessionKeyPrefix}${sessionID}`
  }

  private async writeStoredSession(sessionID: string, acpSessionId: string, cwd: string): Promise<void> {
    const row: StoredSession = { v: 1, acpSessionId, cwd, updated: Date.now() }
    try {
      await this.options.storage.set(this.sessionKey(sessionID), row as unknown as never)
    } catch (error) {
      this.log(`session mapping write failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  private async removeStoredSession(sessionID: string): Promise<void> {
    try {
      await this.options.storage.remove(this.sessionKey(sessionID))
    } catch {
      // nothing stored, or storage is unavailable
    }
  }

  private async ensureAcp(sessionID: string, state: SessionState, cwd: string): Promise<void> {
    if (!state.acp) {
      const acp = new AcpClient({
        runtime: this.options.runtime!,
        cwd,
        profile: this.profile,
        permissionMode: this.permissionMode,
        onUpdate: (acpSessionId, update) => this.onUpdate(state, acpSessionId, update),
        onPermissionRequest: (_acpSessionId, params) => this.handlePermission(state, params),
        onExit: (reason) => {
          this.log(`acp exited: ${reason}`)
          if (state.acp === acp) {
            state.acp = undefined
            state.acpSessionId = undefined
            state.model = undefined
            state.effort = undefined
          }
        },
      })
      await acp.start()
      state.acp = acp
    }
    if (!state.acpSessionId) {
      const stored = await this.readStoredSession(sessionID)
      let resumed = false
      if (stored && stored.cwd === cwd) {
        try {
          const loaded = await state.acp.loadSession(stored.acpSessionId, cwd)
          state.acpSessionId = loaded.sessionId
          resumed = true
          this.log(`acp session resumed: ${loaded.sessionId} (${cwd})`)
        } catch (error) {
          this.log(`session/load failed, starting a new CLI session: ${String((error as Error)?.message ?? error)}`)
        }
      }
      if (!resumed) {
        const session = await state.acp.newSession(cwd)
        state.acpSessionId = session.sessionId
        await this.writeStoredSession(sessionID, session.sessionId, cwd)
        this.log(`acp session opened: ${session.sessionId} (${cwd})`)
      }
      state.model = undefined
      state.effort = undefined
      state.freshSession = !resumed
    }
  }

  private async executeTurn(state: SessionState, input: RunTurnInput): Promise<TurnResult> {
    const acp = state.acp!
    const acpSessionId = state.acpSessionId!
    const profile = this.profile
    const tools = new ToolEventTracker(input.emit, {
      prefix: profile.toolPrefix,
      announceInProgress: profile.announceInProgress,
      toolName: (update) => profile.toolName(update),
    })
    const result = { text: "", reasoning: "", stopReason: "unknown", toolEvents: 0, toolTrace: tools.trace }

    // One cancel path for the host's abort signal and for lifecycle events: send
    // `session/cancel` once and arm a watchdog, because the CLI can take ~10s to settle
    // (or hang) while a permission ask is pending.
    const turnAbort = new AbortController()
    let cancelTimer: ReturnType<typeof setTimeout> | undefined
    const cancelTurn = (reason: string) => {
      if (turnAbort.signal.aborted) return
      turnAbort.abort()
      this.log(`turn aborted (${reason}); sending session/cancel`)
      acp.cancel(acpSessionId)
      cancelTimer = setTimeout(() => {
        this.log(`turn did not settle within ${CANCEL_GRACE_MS}ms after cancel; killing the CLI process tree`)
        if (state.acp === acp) {
          state.acp = undefined
          state.acpSessionId = undefined
          state.model = undefined
          state.effort = undefined
        }
        void acp.dispose()
      }, CANCEL_GRACE_MS)
      cancelTimer.unref?.()
    }
    const onHostAbort = () => cancelTurn("host aborted the request")
    if (input.signal.aborted) turnAbort.abort()
    else input.signal.addEventListener("abort", onHostAbort, { once: true })
    state.activeTurn = { sessionID: input.sessionID, signal: turnAbort.signal, cancel: cancelTurn }

    try {
      if (!turnAbort.signal.aborted) {
        if (state.model !== input.model) {
          state.model = undefined
          if (profile.modelSwitchByConfig) {
            const reported = await acp.setConfigOption(acpSessionId, profile.modelConfigId, input.model)
            this.applyConfig(state, reported)
            const current = configValue(reported, profile.modelConfigId) ?? state.model
            if (current !== undefined && current !== input.model) {
              throw new Error(`模型切换未生效：请求 ${input.model}，${profile.toolLabel} 报告 ${current}`)
            }
          } else {
            await acp.setModel(acpSessionId, input.model)
            if (state.model !== undefined && state.model !== input.model) {
              throw new Error(`模型切换未生效：请求 ${input.model}，${profile.toolLabel} 报告 ${state.model}`)
            }
          }
          if (state.model === undefined) state.model = input.model
          this.log(`model set: ${state.model}`)
        }
        if (
          !turnAbort.signal.aborted &&
          input.effort !== undefined &&
          input.effort.length > 0 &&
          state.effort !== input.effort
        ) {
          state.effort = undefined
          const reported = await acp.setConfigOption(acpSessionId, profile.effortConfigId, input.effort)
          this.applyConfig(state, reported)
          const current = configValue(reported, profile.effortConfigId) ?? state.effort
          if (current !== undefined && current !== input.effort) {
            throw new Error(`推理强度未生效：请求 ${input.effort}，${profile.toolLabel} 报告 ${current}`)
          }
          state.effort = input.effort
          this.log(`effort set: ${input.effort}`)
        }
      }

      // A stop that arrived while the session was starting or the model was being applied
      // must not send the prompt afterwards.
      if (turnAbort.signal.aborted) {
        result.stopReason = "cancelled"
      } else {
        state.turnSink = (update) => {
          const kind = update.sessionUpdate
          if (kind === "agent_message_chunk") {
            const text = contentText(update.content)
            if (text) {
              result.text += text
              input.emit({ type: "text", text })
            }
          } else if (kind === "agent_thought_chunk") {
            const text = contentText(update.content)
            if (text) {
              result.reasoning += text
              input.emit({ type: "reasoning", text })
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            tools.apply(update)
          }
        }

        // A CLI session created fresh (first turn, or after a failed resume) has no memory
        // of earlier OpenCode messages, so the transcript travels with this one prompt.
        const promptText =
          state.freshSession === true && input.historySeed !== undefined && input.historySeed.length > 0
            ? `${input.historySeed}\n\n当前用户消息：\n${input.text}`
            : input.text
        state.freshSession = false

        try {
          const response = await acp.prompt(acpSessionId, promptText)
          result.stopReason = String(response?.stopReason ?? "unknown")
        } catch (error) {
          // The watchdog disposed the CLI after a cancelled turn; that is a clean stop.
          if (!turnAbort.signal.aborted) throw error
          result.stopReason = "cancelled"
        }
      }
    } finally {
      if (cancelTimer !== undefined) clearTimeout(cancelTimer)
      input.signal.removeEventListener("abort", onHostAbort)
      tools.settleRemaining(turnAbort.signal.aborted ? "已停止，工具调用未返回结果" : "工具调用未返回结果即结束")
      state.turnSink = undefined
      if (state.activeTurn?.cancel === cancelTurn) state.activeTurn = undefined
      // CodeBuddy 2.192 can cancel the next prompt on the same process too.
      // Retain the session mapping for session/load; never retry a submitted prompt.
      if (profile.id === CODEBUDDY_PROVIDER_ID && state.acp === acp &&
          (turnAbort.signal.aborted || result.stopReason === "cancelled")) {
        await this.disposeStateAcp(state)
      }
    }
    result.toolEvents = tools.callCount
    this.log(
      `turn finished: stopReason=${result.stopReason} text=${result.text.length} reasoning=${result.reasoning.length} toolEvents=${result.toolEvents}`,
    )
    input.emit({ type: "finish", reason: finishReason(result.stopReason), raw: result.stopReason })
    return result
  }

  /**
   * Relay one `session/request_permission` to the host. Fails closed: a request from
   * another session, outside a turn, or without a host approval bridge is declined;
   * a cancelled turn leaves the ask unanswered so `session/cancel` settles the CLI.
   */
  private async handlePermission(state: SessionState, params: AcpPermissionParams): Promise<AcpPermissionReply | undefined> {
    const turn = state.activeTurn
    if (!turn || state.acpSessionId === undefined || params.sessionId !== state.acpSessionId) {
      this.log("permission request declined: no active turn or ACP session mismatch")
      return selectPermissionOption(params.options, "denied")
    }
    if (turn.signal.aborted) return undefined
    const assert = this.options.assertPermission
    if (!assert) {
      this.log("permission request declined: no host approval bridge")
      return selectPermissionOption(params.options, "denied")
    }
    const input = permissionAssertInput(params, turn.sessionID, this.profile.permissionAction, (call) => this.profile.toolName(call as Record<string, unknown>))
    this.log(
      `permission asked: action=${input.action} tool=${String(input.metadata?.tool ?? "?")} kind=${String(input.metadata?.kind ?? "-")}`,
    )
    let decision: PermissionDecision
    try {
      decision = await assert(input, turn.signal)
    } catch (error) {
      this.log(`permission assertion failed: ${String((error as Error)?.message ?? error)}`)
      decision = "denied"
    }
    if (turn.signal.aborted || decision === "interrupted") {
      this.log("permission request left unanswered: turn cancelled")
      return undefined
    }
    const reply = selectPermissionOption(params.options, decision === "allowed" ? "allowed" : "denied")
    this.log(`permission answered: ${decision} -> ${reply === "cancelled" ? "cancelled" : reply.optionId}`)
    return reply
  }

  private async disposeStateAcp(state: SessionState): Promise<void> {
    const acp = state.acp
    state.acp = undefined
    state.acpSessionId = undefined
    state.model = undefined
    state.effort = undefined
    state.turnSink = undefined
    state.activeTurn = undefined
    state.freshSession = undefined
    if (acp) await acp.dispose()
  }

  /**
   * Stop one OpenCode session: kill its CLI process tree and forget its in-memory state.
   * `forget` also drops the persisted OpenCode↔ACP session mapping; plugin teardown
   * keeps it so the next activation can `session/load` the same CLI conversation.
   */
  async stopSession(sessionID: string, reason = "session closed", forget = true): Promise<void> {
    const state = this.sessions.get(sessionID)
    if (!state) {
      if (forget) await this.removeStoredSession(sessionID)
      return
    }
    this.sessions.delete(sessionID)
    this.log(`stopping session ${sessionID}: ${reason}`)
    const closing = this.disposeStateAcp(state)
    await Promise.allSettled([state.chain, closing])
    if (forget) await this.removeStoredSession(sessionID)
  }

  /** Plugin teardown: stop every child process this activation started, keeping session mappings. */
  async disposeAll(): Promise<void> {
    const ids = [...this.sessions.keys()]
    await Promise.allSettled(ids.map((sessionID) => this.stopSession(sessionID, "plugin disposed", false)))
  }
}

/** Text carried by an ACP content block (object or array of blocks). */
export function contentText(content: unknown): string {
  if (!content) return ""
  if (Array.isArray(content)) return content.map(contentText).join("")
  if (typeof content === "string") return content
  if (typeof content !== "object") return ""
  const block = content as { type?: unknown; text?: unknown }
  if (block.type === "text" && typeof block.text === "string") return block.text
  return ""
}

/**
 * Stable OpenCode tool name for an ACP tool kind (`read`, `edit`, `execute`, ...).
 * The CLI's `title` changes between updates, so it cannot name the call; it travels in
 * the input JSON instead.
 */
export function toolNameFor(kind: unknown, prefix = "doubao_"): string {
  const raw = typeof kind === "string" ? kind.trim().toLowerCase() : ""
  const clean = raw.replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "")
  return `${prefix}${clean.length > 0 ? clean : "tool"}`
}

/** The JSON input a provider-executed tool card carries. */
export function toolCallInput(update: Record<string, unknown>): Record<string, unknown> {
  const input: Record<string, unknown> = {}
  if (typeof update.title === "string" && update.title.length > 0) input.title = update.title
  if (typeof update.kind === "string" && update.kind.length > 0) input.kind = update.kind
  if (Array.isArray(update.locations) && update.locations.length > 0) input.locations = update.locations
  if (update.rawInput !== undefined) input.rawInput = update.rawInput
  return input
}

/** Result text of a terminal `tool_call_update`: content blocks first, then `rawOutput`. */
export function toolResultText(update: Record<string, unknown>): string {
  const parts: string[] = []
  const content = update.content
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== "object") continue
      const block = item as Record<string, unknown>
      if (block.type === "content") {
        const text = contentText(block.content)
        if (text.length > 0) parts.push(text)
      } else if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text)
      } else if (block.type === "diff" && typeof block.path === "string") {
        parts.push(block.path)
      }
    }
  } else if (typeof content === "string") {
    parts.push(content)
  }
  const joined = parts.join("").trim()
  if (joined.length > 0) return joined
  const rawOutput = update.rawOutput
  if (typeof rawOutput === "string") return rawOutput.trim()
  if (rawOutput && typeof rawOutput === "object") {
    const record = rawOutput as Record<string, unknown>
    if (typeof record.text === "string" && record.text.trim().length > 0) return record.text.trim()
    try {
      const json = JSON.stringify(rawOutput)
      if (typeof json === "string") return json
    } catch {
      // fall through
    }
    return String(rawOutput)
  }
  return ""
}

export interface ToolTrackerOptions {
  /** OpenCode tool-name prefix, e.g. `doubao_` or `codebuddy_`. */
  readonly prefix?: string
  /**
   * Announce the card on the very first `in_progress` sighting (Doubao), or wait until
   * a pending or terminal status arrives (CodeBuddy can stream partial arguments).
   */
  readonly announceInProgress?: boolean
  /** A stable tool name from CLI metadata, or undefined to fall back to the ACP kind. */
  readonly toolName?: (update: Record<string, unknown>) => string | undefined
}

interface TrackedCall {
  readonly id: string
  /** Latest merged view of this call's updates (fields accumulate across updates). */
  merged: Record<string, unknown>
  tool: string
  announced: boolean
  settled: boolean
  metaTool?: string
}

/**
 * One call's whole life as an OpenCode tool card: `tool-call` once, `tool-result` once
 * when it reaches `completed`/`failed`. A duplicate terminal update is ignored; calls
 * still open when the turn ends are settled as errors.
 */
export class ToolEventTracker {
  readonly trace: ToolTraceEntry[] = []
  callCount = 0
  private readonly calls = new Map<string, TrackedCall>()
  private readonly emit: (event: TurnEvent) => void
  private readonly prefix: string
  private readonly announceInProgress: boolean
  private readonly toolName: ((update: Record<string, unknown>) => string | undefined) | undefined

  constructor(emit: (event: TurnEvent) => void, options: ToolTrackerOptions = {}) {
    this.emit = emit
    this.prefix = options.prefix ?? "doubao_"
    this.announceInProgress = options.announceInProgress ?? true
    this.toolName = options.toolName
  }

  private announce(call: TrackedCall): void {
    const kind = call.merged.kind
    const source = call.metaTool ?? (typeof kind === "string" && kind.length > 0 ? kind : undefined)
    const tool = toolNameFor(source, this.prefix)
    const input = toolCallInput(call.merged)
    call.announced = true
    call.tool = tool
    this.callCount += 1
    this.trace.push({ kind: "call", id: call.id, tool, input })
    this.emit({ type: "tool-call", id: call.id, tool, input })
  }

  apply(update: Record<string, unknown>): void {
    const id = typeof update.toolCallId === "string" && update.toolCallId.length > 0 ? update.toolCallId : undefined
    if (id === undefined) return
    let call = this.calls.get(id)
    if (!call) {
      call = { id, merged: {}, tool: "", announced: false, settled: false }
      this.calls.set(id, call)
    }
    if (!call.announced) call.merged = { ...call.merged, ...update }
    if (call.metaTool === undefined && this.toolName) {
      const fromUpdate = this.toolName(update)
      if (fromUpdate !== undefined) call.metaTool = fromUpdate
    }
    const status = typeof update.status === "string" ? update.status : ""
    if (!call.announced) {
      const ready =
        this.announceInProgress || status === "pending" || TERMINAL_TOOL_STATUS.has(status)
      if (ready) this.announce(call)
    }
    if (!call.announced || call.settled) return
    if (!TERMINAL_TOOL_STATUS.has(status)) return
    call.settled = true
    const text = toolResultText(update)
    const isError = status === "failed"
    this.trace.push({ kind: "result", id: call.id, tool: call.tool, text, isError })
    this.emit({ type: "tool-result", id: call.id, tool: call.tool, text, isError })
  }

  settleRemaining(message: string): void {
    for (const call of this.calls.values()) {
      if (call.settled) continue
      call.settled = true
      // A call that never reached args/status was only a progress placeholder: no card.
      if (!call.announced) continue
      this.trace.push({ kind: "result", id: call.id, tool: call.tool, text: message, isError: true })
      this.emit({ type: "tool-result", id: call.id, tool: call.tool, text: message, isError: true })
    }
  }
}

function optionIdOf(option: AcpPermissionOption): string | undefined {
  return typeof option.optionId === "string" && option.optionId.length > 0 ? option.optionId : undefined
}

/**
 * The ACP answer for one OpenCode decision. Only `allow_once` can grant, so an approval
 * never becomes a session or permanent option. A denial prefers the plain `reject`
 * option over `reject_and_stop`, which would end the turn as well.
 */
export function selectPermissionOption(
  options: ReadonlyArray<AcpPermissionOption> | undefined,
  decision: PermissionDecision,
): AcpPermissionReply {
  const list = Array.isArray(options) ? options : []
  if (decision === "allowed") {
    const allow = list.find((option) => option.kind === "allow_once" && optionIdOf(option) !== undefined)
    const allowId = allow ? optionIdOf(allow) : undefined
    return allowId ? { optionId: allowId } : "cancelled"
  }
  const rejects = list.filter((option) => {
    if (optionIdOf(option) === undefined) return false
    if (option.kind === "reject_once" || option.kind === "reject_always") return true
    return /reject|deny/i.test(String(option.optionId ?? ""))
  })
  const pick =
    rejects.find((option) => option.optionId === "reject") ??
    rejects.find((option) => option.optionId !== "reject_and_stop") ??
    rejects[0]
  const pickId = pick ? optionIdOf(pick) : undefined
  return pickId ? { optionId: pickId } : "cancelled"
}

function boundedJson(value: unknown): string {
  try {
    const text = JSON.stringify(value)
    if (typeof text !== "string") return String(value)
    return text.length > METADATA_INPUT_LIMIT ? `${text.slice(0, METADATA_INPUT_LIMIT)}…` : text
  } catch {
    return String(value)
  }
}

/**
 * Map one CLI approval ask to OpenCode's permission domain. Every ask uses the provider's
 * dedicated action (e.g. `doubao-cli`, `codebuddy-cli`): the CLI already decided it needs
 * approval, and a native action such as `read` could be auto-allowed by OpenCode's own
 * rules without ever prompting.
 */
export function permissionAssertInput(
  params: AcpPermissionParams,
  sessionID: string,
  action: string = PERMISSION_ACTION,
  toolName?: (call: AcpPermissionToolCall) => string | undefined,
): PermissionAssertInput {
  const call = params.toolCall ?? {}
  const locations = Array.isArray(call.locations)
    ? call.locations
        .map((entry) => (entry && typeof entry.path === "string" ? entry.path.trim() : ""))
        .filter((path) => path.length > 0)
    : []
  const resources = [...locations]
  const rawInput = call.rawInput
  if (resources.length === 0 && rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const record = rawInput as Record<string, unknown>
    for (const field of RESOURCE_FIELDS) {
      const value = record[field]
      if (typeof value === "string" && value.trim().length > 0) {
        resources.push(value.trim())
        break
      }
    }
  }
  const title = typeof call.title === "string" && call.title.trim().length > 0 ? call.title.trim() : undefined
  const toolCallId = typeof call.toolCallId === "string" && call.toolCallId.length > 0 ? call.toolCallId : undefined
  if (resources.length === 0) resources.push(title ?? toolCallId ?? "unknown")
  const kind = typeof call.kind === "string" && call.kind.length > 0 ? call.kind : undefined
  const metaTool = toolName ? toolName(call) : undefined
  const metadata: Record<string, unknown> = {
    provider: "openchamber-cli-bridge",
    tool: title ?? metaTool ?? kind ?? "unknown",
    ...(kind === undefined ? {} : { kind }),
    ...(metaTool === undefined ? {} : { toolName: metaTool }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
    ...(locations.length > 0 ? { locations } : {}),
    ...(rawInput === undefined ? {} : { input: boundedJson(rawInput) }),
  }
  return { sessionID, action, resources, metadata }
}

function replayResult(result: TurnResult, emit: (event: TurnEvent) => void): void {
  if (result.reasoning) emit({ type: "reasoning", text: result.reasoning })
  if (result.text) emit({ type: "text", text: result.text })
  for (const entry of result.toolTrace ?? []) {
    if (entry.kind === "call") emit({ type: "tool-call", id: entry.id, tool: entry.tool, input: entry.input })
    else emit({ type: "tool-result", id: entry.id, tool: entry.tool, text: entry.text ?? "", isError: entry.isError === true })
  }
  emit({ type: "finish", reason: finishReason(result.stopReason), raw: result.stopReason })
}
