// ACP client for `doubao acp serve` over stdio (newline-delimited JSON-RPC 2.0).
//
// One AcpClient owns one child process. It speaks only the ACP methods this plugin
// needs: initialize, session/new, session/load, session/set_model,
// session/set_config_option, session/prompt and session/cancel. It never touches the
// CLI's credential storage.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { CLIENT_INFO, DEFAULT_PERMISSION_MODE, resolvePermissionModeFor, withLoginHint } from "./config.ts"
import { DOUBAO_PROFILE, type ProviderProfile } from "./profiles.ts"
import type { Runtime } from "./runtime.ts"

export interface AcpPermissionOption {
  readonly optionId?: string
  readonly name?: string
  readonly kind?: string
}

export interface AcpPermissionToolCall {
  readonly toolCallId?: string
  readonly title?: string
  readonly kind?: string
  readonly locations?: ReadonlyArray<{ readonly path?: string }>
  readonly rawInput?: unknown
  readonly _meta?: Record<string, unknown>
}

/** `session/request_permission` params as the CLI sends them. */
export interface AcpPermissionParams {
  readonly sessionId?: string
  readonly toolCall?: AcpPermissionToolCall
  readonly options?: ReadonlyArray<AcpPermissionOption>
}

/** A selected option id, an explicit `cancelled` outcome, or nothing at all (the host is stopping). */
export type AcpPermissionReply = { readonly optionId: string } | "cancelled"

export interface AcpConfigOption {
  readonly type?: string
  readonly id?: string
  readonly name?: string
  readonly currentValue?: string
  readonly options?: ReadonlyArray<{ readonly value?: string; readonly name?: string; readonly _meta?: Record<string, unknown> }>
}

export interface AcpSessionResult {
  readonly sessionId: string
  readonly configOptions?: ReadonlyArray<AcpConfigOption>
}

export interface AcpAgentInfo {
  readonly name?: string
  readonly version?: string
}

export interface AcpClientOptions {
  readonly runtime: Runtime
  readonly cwd: string
  readonly profile?: ProviderProfile
  readonly permissionMode?: string
  readonly onUpdate?: (sessionId: string, update: Record<string, unknown>) => void
  /**
   * Relay a CLI approval ask. Resolve with an option id or `"cancelled"`, or `undefined`
   * to leave the request unanswered because the turn is being cancelled (the CLI settles
   * it after `session/cancel`). Without a handler every ask is declined.
   */
  readonly onPermissionRequest?: (
    sessionId: string,
    params: AcpPermissionParams,
  ) => Promise<AcpPermissionReply | undefined> | AcpPermissionReply | undefined
  readonly onExit?: (reason: string) => void
}

interface Pending {
  readonly resolve: (value: any) => void
  readonly reject: (error: Error) => void
  readonly timer?: ReturnType<typeof setTimeout>
}

const CONTROL_TIMEOUT_MS = 60_000

export class AcpClient {
  private readonly options: AcpClientOptions
  private child: ChildProcessWithoutNullStreams | undefined
  private starting: Promise<AcpAgentInfo> | undefined
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private buffer = ""
  private stderrTail = ""
  private exited = false
  private disposed = false
  /** Permission requests the CLI raised and this plugin declined (v0.1 never auto-allows). */
  declinedPermissions = 0

  constructor(options: AcpClientOptions) {
    this.options = options
  }

  get pid(): number | undefined {
    return this.child?.pid
  }

  get stderr(): string {
    return this.stderrTail
  }

  /** Spawn the CLI and complete the ACP handshake. Safe to call more than once. */
  start(): Promise<AcpAgentInfo> {
    this.starting ??= this.spawnAndInitialize()
    return this.starting
  }

  private get profile(): ProviderProfile {
    return this.options.profile ?? DOUBAO_PROFILE
  }

  private async spawnAndInitialize(): Promise<AcpAgentInfo> {
    const profile = this.profile
    const resolved = resolvePermissionModeFor(
      profile.allowedPermissionModes,
      profile.defaultPermissionMode ?? DEFAULT_PERMISSION_MODE,
      profile.permissionModeEnv,
    )
    const mode = this.options.permissionMode ?? resolved.mode
    const { runtime, cwd } = this.options
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (profile.id === "doubao-cli") env.DOUBAO_CLI_NO_UPDATE_CHECK = "1"
    const child = spawn(runtime.node, [runtime.script, ...profile.launchArgs(cwd, mode)], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })
    this.child = child
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => this.onStdout(chunk))
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000)
    })
    child.on("error", (error) => this.onProcessGone(`无法启动 ${profile.toolLabel}：${error.message}`))
    child.on("exit", (code, signal) => this.onProcessGone(`${profile.toolLabel} 进程已退出（code=${code ?? "null"}, signal=${signal ?? "null"}）`))

    try {
      const init = await this.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: CLIENT_INFO.name, title: CLIENT_INFO.title, version: CLIENT_INFO.version },
      })
      this.notify("notifications/initialized", {})
      const info = (init?.agentInfo ?? {}) as AcpAgentInfo
      return { name: typeof info.name === "string" ? info.name : undefined, version: typeof info.version === "string" ? info.version : undefined }
    } catch (error) {
      await this.dispose()
      const message = (error as Error).message
      const detail = stderrDetail(this.stderrTail)
      throw new Error(withLoginHint(message.includes(detail) ? message : `${message}${detail}`, profile.loginHint))
    }
  }

  private onProcessGone(reason: string): void {
    if (this.exited) return
    this.exited = true
    this.starting = undefined
    const error = new Error(withLoginHint(`${reason}${stderrDetail(this.stderrTail)}`, this.profile.loginHint))
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    if (!this.disposed) this.options.onExit?.(reason)
  }

  private write(message: Record<string, unknown>): boolean {
    const child = this.child
    if (!child || this.exited || child.stdin.destroyed) return false
    try {
      child.stdin.write(JSON.stringify(message) + "\n")
      return true
    } catch {
      return false
    }
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    let index: number
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (line.length === 0) continue
      let message: Record<string, any>
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      this.onMessage(message)
    }
  }

  private onMessage(message: Record<string, any>): void {
    // Each direction owns its request IDs; only responses settle our requests.
    if (!("method" in message) && ("result" in message || "error" in message) && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id)!
      this.pending.delete(message.id)
      if (pending.timer) clearTimeout(pending.timer)
      if (message.error) {
        pending.reject(
          new Error(withLoginHint(String(message.error.message ?? JSON.stringify(message.error)), this.profile.loginHint)),
        )
      } else {
        pending.resolve(message.result)
      }
      return
    }
    if (message.method === "session/update" && message.params) {
      const sessionId = String(message.params.sessionId ?? "")
      const update = message.params.update
      if (sessionId && update && typeof update === "object") {
        this.options.onUpdate?.(sessionId, update as Record<string, unknown>)
      }
      return
    }
    if (message.method && message.id !== undefined && message.id !== null) {
      this.answerAgentRequest(message.id, String(message.method), message.params)
    }
  }

  /**
   * Agent-to-client requests. `session/request_permission` is relayed through the
   * configured handler; without one, every ask is declined. Other requests are unsupported
   * because `initialize` advertises no fs or terminal capabilities.
   */
  private answerAgentRequest(id: number | string, method: string, params: any): void {
    if (method === "session/request_permission") {
      void this.answerPermission(id, params)
      return
    }
    this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not supported: ${method}` } })
  }

  private async answerPermission(id: number | string, params: any): Promise<void> {
    const handler = this.options.onPermissionRequest
    if (!handler) {
      this.declinedPermissions += 1
      this.write({ jsonrpc: "2.0", id, result: declineOutcome(params) })
      return
    }
    let reply: AcpPermissionReply | undefined
    try {
      reply = await handler(String(params?.sessionId ?? ""), (params ?? {}) as AcpPermissionParams)
    } catch {
      reply = declineReply(params)
    }
    if (reply === undefined) return
    const result =
      reply === "cancelled" ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: reply.optionId } }
    this.write({ jsonrpc: "2.0", id, result })
  }

  request(method: string, params: Record<string, unknown>, timeoutMs = CONTROL_TIMEOUT_MS): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      if (!this.write({ jsonrpc: "2.0", id, method, params })) {
        reject(new Error(`${this.profile.toolLabel} 未运行，无法发送 ${method}`))
        return
      }
      const entry: Pending = { resolve, reject }
      if (timeoutMs > 0) {
        ;(entry as { timer?: ReturnType<typeof setTimeout> }).timer = setTimeout(() => {
          if (!this.pending.has(id)) return
          this.pending.delete(id)
          reject(new Error(`${this.profile.toolLabel} 请求超时：${method}`))
        }, timeoutMs)
      }
      this.pending.set(id, entry)
    })
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.write({ jsonrpc: "2.0", method, params })
  }

  /**
   * Open a new ACP session. The CLI intermittently answers `session/new` with
   * "所选权限模式不可用。" (observed on 2.41.1); a short retry on the same process recovers.
   */
  newSession(cwd: string): Promise<AcpSessionResult> {
    return this.requestWithTransientRetry("session/new", { cwd, mcpServers: [] }, (result) => {
      const sessionId = String(result?.sessionId ?? "")
      if (!sessionId) throw new Error(`${this.profile.toolLabel} 未返回会话 ID`)
      return { sessionId, configOptions: result?.configOptions }
    })
  }

  /** Reopen a previously created ACP session in this process (`session/load`). */
  loadSession(sessionId: string, cwd: string): Promise<AcpSessionResult> {
    return this.requestWithTransientRetry("session/load", { sessionId, cwd, mcpServers: [] }, (result) => {
      const loaded = String(result?.sessionId ?? sessionId)
      return { sessionId: loaded, configOptions: result?.configOptions }
    })
  }

  private async requestWithTransientRetry<T>(
    method: string,
    params: Record<string, unknown>,
    map: (result: any) => T,
  ): Promise<T> {
    let lastError: unknown
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        return map(await this.request(method, params))
      } catch (error) {
        lastError = error
        const message = String((error as Error)?.message ?? error)
        const transient = /权限模式不可用|permission mode/i.test(message)
        if (!transient || attempt === 4 || this.exited) break
        await new Promise((resolve) => setTimeout(resolve, 700 * attempt))
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.request("session/set_model", { sessionId, modelId })
  }

  /** Change one select config option (e.g. `effort`); returns the CLI's reported config options. */
  async setConfigOption(sessionId: string, configId: string, value: string): Promise<AcpConfigOption[] | undefined> {
    const result = await this.request("session/set_config_option", { sessionId, configId, value })
    return Array.isArray(result?.configOptions) ? (result.configOptions as AcpConfigOption[]) : undefined
  }

  prompt(sessionId: string, text: string): Promise<{ stopReason?: string }> {
    return this.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, 0)
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId })
  }

  /** Kill the child and, on Windows, its whole process tree so no doubao.exe is orphaned. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.starting = undefined
    const child = this.child
    this.child = undefined
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer)
      pending.reject(new Error(`${this.profile.toolLabel} 已停止`))
    }
    this.pending.clear()
    if (!child || this.exited || child.pid === undefined) return
    this.exited = true
    await killTree(child)
  }
}

/** Short stderr tail appended to process errors; the CLI logs its login errors there. */
function stderrDetail(stderrTail: string): string {
  const detail = stderrTail
    .trim()
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-3)
    .join(" | ")
  return detail ? `：${detail.slice(0, 500)}` : ""
}

/** The safe fallback when nobody relays the ask: pick a reject option, never an allow. */
function declineReply(params: any): AcpPermissionReply {
  const options: ReadonlyArray<AcpPermissionOption> = Array.isArray(params?.options) ? params.options : []
  const reject =
    options.find((option) => option.kind === "reject_once" && typeof option.optionId === "string") ??
    options.find((option) => option.kind === "reject_always" && typeof option.optionId === "string")
  return reject?.optionId ? { optionId: reject.optionId } : "cancelled"
}

function declineOutcome(params: any): Record<string, unknown> {
  const reply = declineReply(params)
  return reply === "cancelled" ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: reply.optionId } }
}

function killTree(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }
    child.once("exit", finish)
    const timer = setTimeout(finish, 3000)
    timer.unref?.()
    try {
      child.stdin.end()
    } catch {
      // already closed
    }
    if (process.platform === "win32" && child.pid !== undefined) {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
      killer.once("error", () => {
        try {
          child.kill()
        } catch {
          // already gone
        }
      })
      killer.once("exit", () => {
        // The wrapper's own exit event settles the promise; do not wait forever if it never fires.
        setTimeout(finish, 500).unref?.()
      })
    } else {
      try {
        child.kill("SIGTERM")
      } catch {
        finish()
      }
    }
  })
}
