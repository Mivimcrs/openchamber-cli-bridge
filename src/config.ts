// Shared identifiers for the OpenChamber CLI Bridge plugin (v0.1: Doubao CLI).

import { readFileSync } from "node:fs"

/** The plugin id declared to OpenCode. Must not equal `opencode` or start with `opencode.`. */
export const PLUGIN_ID = "openchamber-cli-bridge"
export const PACKAGE_NAME = "openchamber-cli-bridge"

/** The provider id this plugin registers. */
export const PROVIDER_ID = "doubao-cli"
export const PROVIDER_NAME = "豆包 CLI"
/** `Provider.Info.package`; core strips the `aisdk:` prefix before the `sdk` hook sees it. */
export const PROVIDER_PACKAGE = `aisdk:${PACKAGE_NAME}`

export function packageVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
    return typeof manifest.version === "string" ? manifest.version : "0.0.0"
  } catch {
    return "0.0.0"
  }
}

/** Honest client identity sent in the ACP `initialize` handshake. */
export const CLIENT_INFO = { name: PACKAGE_NAME, title: "OpenChamber CLI Bridge", version: packageVersion() } as const

/** The session id is set by core on every `model.request`; the rest are written by this plugin. */
export const SESSION_HEADER = "x-opencode-session-id"
export const KIND_HEADER = "x-opencode-cli-bridge-kind"
export const ROUTE_HEADER = "x-opencode-cli-bridge-generation"

/** Provider option key the `context` hook writes: the request's OpenCode message ids, in order. */
export const MESSAGES_OPTION = "messages"

/**
 * The doubao CLI permission mode this plugin starts with. `ask_risky` keeps the CLI's own
 * approval checks for risky operations; the plugin never passes `always_allow` or
 * `--dangerously-bypass-approvals-and-sandbox`.
 */
export const DEFAULT_PERMISSION_MODE = "ask_risky"

/**
 * Permission modes this plugin will start the CLI with. `ask_always` is stricter than
 * the default and exists so the approval relay can be exercised; `always_allow` and
 * bypass flags are never accepted.
 */
export const ALLOWED_PERMISSION_MODES = ["ask_risky", "ask_always"] as const
export type PermissionMode = (typeof ALLOWED_PERMISSION_MODES)[number]

/** Shared permission-mode resolution for a provider profile. */
export function resolvePermissionModeFor(
  allowed: readonly string[],
  fallback: string,
  envName: string,
  env: NodeJS.ProcessEnv = process.env,
): { mode: string; rejected?: string } {
  const raw = env[envName]?.trim()
  if (!raw) return { mode: fallback }
  if (allowed.includes(raw)) return { mode: raw }
  return { mode: fallback, rejected: raw }
}

/** Read `CLI_BRIDGE_PERMISSION_MODE`; unsupported values are ignored, not forwarded. */
export function resolvePermissionMode(env: NodeJS.ProcessEnv = process.env): { mode: PermissionMode; rejected?: string } {
  return resolvePermissionModeFor(ALLOWED_PERMISSION_MODES, DEFAULT_PERMISSION_MODE, "CLI_BRIDGE_PERMISSION_MODE", env) as {
    mode: PermissionMode
    rejected?: string
  }
}

/** The single placeholder model id published when no usable doubao CLI is found. */
export const PLACEHOLDER_MODEL_ID = "doubao-cli-not-installed"
export const PLACEHOLDER_TEXT =
  "未检测到可用的豆包 CLI（@bytedance/doubao-cli）。请先执行 `npm install -g @bytedance/doubao-cli`，" +
  "在终端运行 `doubao login` 完成登录，然后重载 OpenCode 或重启服务。本插件不读取、不保存任何登录凭据。"

/** The placeholder model published when the CLI exists but model discovery failed (e.g. login expired). */
export const UNAVAILABLE_MODEL_ID = "doubao-cli-models-unavailable"
export const UNAVAILABLE_MODEL_NAME = "豆包 CLI 未获取到模型 — 选择查看修复方法"
export const DOUBAO_LOGIN_HINT =
  "提示：豆包 CLI 登录可能已失效。请在终端运行 `doubao auth status` 查看登录状态，必要时执行 `doubao login` 重新登录；本插件不读取登录凭据。"
export const CODEBUDDY_LOGIN_HINT =
  "提示：CodeBuddy CLI 需要登录。请在终端运行 `codebuddy`，输入 `/login` 完成浏览器授权后重试；本插件不读取登录凭据。"

export function genericUnavailableText(
  toolLabel: string,
  checkCommand: string | undefined,
  loginCommand: string,
  refreshCommand: string,
  detail?: string,
): string {
  const reason = detail && detail.trim().length > 0 ? `\n\n最近一次错误：${detail.trim().slice(0, 400)}` : ""
  return (
    `未能从 ${toolLabel} 获取模型列表。常见原因是尚未登录或登录已失效。` +
    `请在终端${checkCommand ? `运行 ${checkCommand} 检查登录状态，必要时` : ""}运行 ${loginCommand} 重新登录，` +
    `然后执行 ${refreshCommand} 或重启 OpenCode。本插件不读取、不保存任何登录凭据。` +
    reason
  )
}

export function unavailableModelText(detail?: string): string {
  return genericUnavailableText(
    "豆包 CLI",
    "`doubao auth status`",
    "`doubao login`",
    "`/doubao-refresh-models`",
    detail,
  )
}

/**
 * Add an actionable login hint to CLI errors that look like an expired session.
 * Messages that already name `doubao login` are left untouched.
 */
export function withLoginHint(message: string, hint: string = DOUBAO_LOGIN_HINT): string {
  if (/doubao login/i.test(message)) return message
  const looksLikeAuth =
    /未登录|登录.{0,8}(失效|过期|失败|required)|未授权|unauthoriz|401|authentication|not logged in|login required|credential|token.{0,8}(expired|invalid)/i.test(
      message,
    )
  if (!looksLikeAuth) return message
  return `${message}\n${hint}`
}

export type SessionKind = "primary" | "compaction" | "title" | "generate"

export function parseKind(value: string | undefined): SessionKind | undefined {
  switch (value) {
    case "primary":
    case "compaction":
    case "title":
    case "generate":
      return value
    default:
      return undefined
  }
}
