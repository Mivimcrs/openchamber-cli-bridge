// Provider profiles for the CLI bridge. The ACP core (acp/bridge/convert/index) is shared;
// a profile only declares how one official CLI is located, launched, configured and
// translated into OpenCode's provider / permission / tool-card concepts.

import {
  ALLOWED_PERMISSION_MODES,
  CODEBUDDY_LOGIN_HINT,
  DEFAULT_PERMISSION_MODE,
  DOUBAO_LOGIN_HINT,
  PLACEHOLDER_MODEL_ID,
  PLACEHOLDER_TEXT,
  PROVIDER_ID,
  PROVIDER_NAME,
  UNAVAILABLE_MODEL_ID,
  UNAVAILABLE_MODEL_NAME,
  genericUnavailableText,
  unavailableModelText,
} from "./config.ts"
import { resolveCodeBuddyRuntime, resolveRuntime, type RuntimeResolution } from "./runtime.ts"

export interface ProviderProfile {
  /** OpenCode provider id, e.g. `doubao-cli`. */
  readonly id: string
  /** OpenCode provider display name. */
  readonly name: string
  /** Product label used in messages, e.g. `豆包 CLI`. */
  readonly toolLabel: string
  readonly storageName: string
  /** Dedicated OpenCode permission action; never a native read/edit/shell action. */
  readonly permissionAction: string
  readonly defaultPermissionMode: string
  readonly allowedPermissionModes: readonly string[]
  readonly permissionModeEnv: string
  readonly toolPrefix: string
  /** Announce a tool card on the first `in_progress` sighting (Doubao) or wait for args/status (CodeBuddy). */
  readonly announceInProgress: boolean
  readonly modelConfigId: string
  readonly effortConfigId: string
  /** Switch model with `session/set_config_option` instead of `session/set_model`. */
  readonly modelSwitchByConfig: boolean
  /** Effort options come from each model option's `_meta.effortOptions` (no per-model probe). */
  readonly effortFromModelMeta: boolean
  readonly loginHint: string
  readonly missingModel: { readonly id: string; readonly name: string; readonly text: string }
  readonly unavailableModel: { readonly id: string; readonly name: string; readonly text: (detail?: string) => string }
  /** Slash command that re-discovers this provider's models. */
  readonly refreshCommand: string
  readonly catalogKey: string
  readonly sessionKeyPrefix: string
  resolveRuntime(env?: NodeJS.ProcessEnv): RuntimeResolution
  /** Arguments passed to the node launcher after the CLI script path. */
  launchArgs(cwd: string, mode: string): string[]
  /** A tool name from CLI metadata, or undefined to fall back to the ACP kind. */
  toolName(update: Record<string, unknown>): string | undefined
}

export const DOUBAO_PROFILE: ProviderProfile = {
  id: PROVIDER_ID,
  name: PROVIDER_NAME,
  toolLabel: "豆包 CLI",
  storageName: "doubao-cli",
  permissionAction: "doubao-cli",
  defaultPermissionMode: DEFAULT_PERMISSION_MODE,
  allowedPermissionModes: ALLOWED_PERMISSION_MODES,
  permissionModeEnv: "CLI_BRIDGE_PERMISSION_MODE",
  toolPrefix: "doubao_",
  announceInProgress: true,
  modelConfigId: "model",
  effortConfigId: "effort",
  modelSwitchByConfig: false,
  effortFromModelMeta: false,
  loginHint: DOUBAO_LOGIN_HINT,
  missingModel: { id: PLACEHOLDER_MODEL_ID, name: "未检测到豆包 CLI — 选择查看修复方法", text: PLACEHOLDER_TEXT },
  unavailableModel: { id: UNAVAILABLE_MODEL_ID, name: UNAVAILABLE_MODEL_NAME, text: unavailableModelText },
  refreshCommand: "doubao-refresh-models",
  catalogKey: "cli-bridge/doubao-cli/catalog",
  sessionKeyPrefix: "cli-bridge/doubao-cli/session/",
  resolveRuntime: (env) => resolveRuntime(env),
  launchArgs: (cwd, mode) => ["acp", "serve", "--permission-mode", mode, "-C", cwd],
  toolName: () => undefined,
}

export const CODEBUDDY_PROVIDER_ID = "codebuddy-cli"
export const CODEBUDDY_PROVIDER_NAME = "CodeBuddy CLI"
export const CODEBUDDY_PERMISSION_ACTION = "codebuddy-cli"
export const CODEBUDDY_DEFAULT_PERMISSION_MODE = "default"
export const CODEBUDDY_ALLOWED_PERMISSION_MODES = ["default", "plan"] as const
export const CODEBUDDY_PLACEHOLDER_MODEL_ID = "codebuddy-cli-not-installed"
export const CODEBUDDY_UNAVAILABLE_MODEL_ID = "codebuddy-cli-models-unavailable"

export const CODEBUDDY_PROFILE: ProviderProfile = {
  id: CODEBUDDY_PROVIDER_ID,
  name: CODEBUDDY_PROVIDER_NAME,
  toolLabel: "CodeBuddy CLI",
  storageName: "codebuddy-cli",
  permissionAction: CODEBUDDY_PERMISSION_ACTION,
  defaultPermissionMode: CODEBUDDY_DEFAULT_PERMISSION_MODE,
  allowedPermissionModes: CODEBUDDY_ALLOWED_PERMISSION_MODES,
  permissionModeEnv: "CLI_BRIDGE_CODEBUDDY_PERMISSION_MODE",
  toolPrefix: "codebuddy_",
  announceInProgress: false,
  modelConfigId: "model",
  effortConfigId: "thought_level",
  modelSwitchByConfig: true,
  effortFromModelMeta: true,
  loginHint: CODEBUDDY_LOGIN_HINT,
  missingModel: {
    id: CODEBUDDY_PLACEHOLDER_MODEL_ID,
    name: "未检测到 CodeBuddy CLI — 选择查看修复方法",
    text:
      "未检测到可用的 CodeBuddy CLI（@tencent-ai/codebuddy-code）。请先执行 `npm install -g @tencent-ai/codebuddy-code`，" +
      "在终端运行 `codebuddy` 并输入 `/login` 完成登录，然后重载 OpenCode 或重启服务。本插件不读取、不保存任何登录凭据。",
  },
  unavailableModel: {
    id: CODEBUDDY_UNAVAILABLE_MODEL_ID,
    name: "CodeBuddy CLI 未获取到模型 — 选择查看修复方法",
    text: (detail) =>
      genericUnavailableText(
        "CodeBuddy CLI",
        undefined,
        "`codebuddy` 并输入 `/login`",
        "`/codebuddy-refresh-models`",
        detail,
      ),
  },
  refreshCommand: "codebuddy-refresh-models",
  catalogKey: "cli-bridge/codebuddy-cli/catalog",
  sessionKeyPrefix: "cli-bridge/codebuddy-cli/session/",
  resolveRuntime: (env) => resolveCodeBuddyRuntime(env),
  launchArgs: (_cwd, mode) => ["--acp", "--permission-mode", mode],
  toolName: (update) => {
    const meta = update._meta
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return undefined
    const name = (meta as Record<string, unknown>)["codebuddy.ai/toolName"]
    return typeof name === "string" && name.length > 0 ? name : undefined
  },
}

export const PROVIDER_PROFILES: readonly ProviderProfile[] = [DOUBAO_PROFILE, CODEBUDDY_PROFILE]

export function providerProfile(id: string): ProviderProfile {
  const profile = PROVIDER_PROFILES.find((candidate) => candidate.id === id)
  if (!profile) throw new Error(`openchamber-cli-bridge: unknown provider profile ${id}`)
  return profile
}
