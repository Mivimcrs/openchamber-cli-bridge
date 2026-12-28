// Runtime resolution: where `node` is, and where the doubao CLI entry script is.

import { existsSync, statSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"

export interface Runtime {
  /** JavaScript runtime used to run the CLI's `run.cjs` launcher. */
  readonly node: string
  /** Absolute path of `@bytedance/doubao-cli/scripts/run.cjs`. */
  readonly script: string
}

export type RuntimeResolution = { readonly runtime: Runtime } | { readonly error: string }

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATH ?? env.Path ?? ""
  return raw.split(delimiter).filter((dir) => dir.length > 0)
}

/** Locate a JavaScript runtime able to execute the CLI launcher script. */
export function locateNode(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env.CLI_BRIDGE_NODE
  if (override && isFile(override)) return override
  const names = process.platform === "win32" ? ["node.exe", "node.cmd"] : ["node"]
  for (const dir of pathDirs(env)) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (isFile(candidate)) return candidate
    }
  }
  // When the host itself is plain Node, its own executable can run the script.
  if (/^node(\.exe)?$/i.test(process.execPath)) return process.execPath
  return undefined
}

/** Locate the doubao CLI launcher script (`scripts/run.cjs`). */
export function locateDoubaoScript(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env.DOUBAO_CLI
  if (override && isFile(override)) return override
  const candidates: string[] = []
  const appData = env.APPDATA
  if (appData) {
    candidates.push(join(appData, "npm", "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"))
  }
  for (const dir of pathDirs(env)) {
    // A global npm prefix has `doubao.cmd` next to `node_modules`.
    candidates.push(join(dir, "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"))
    // Some layouts put the shim in a bin directory next to the prefix.
    candidates.push(join(dirname(dir), "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"))
  }
  return candidates.find(isFile)
}

/** Resolve everything a turn needs, or explain what is missing. */
export function resolveRuntime(env: NodeJS.ProcessEnv = process.env): RuntimeResolution {
  const script = locateDoubaoScript(env)
  if (script === undefined) {
    return {
      error:
        "未找到豆包 CLI（@bytedance/doubao-cli）。请执行 `npm install -g @bytedance/doubao-cli`，" +
        "或设置环境变量 DOUBAO_CLI 指向 scripts/run.cjs。",
    }
  }
  const node = locateNode(env)
  if (node === undefined) {
    return {
      error:
        "未找到可运行豆包 CLI 启动脚本的 node。请安装 Node.js 并确保 node 在 PATH 中，" +
        "或设置环境变量 CLI_BRIDGE_NODE 指向 node 可执行文件。",
    }
  }
  return { runtime: { node, script } }
}

/** Locate the CodeBuddy CLI launcher script (`@tencent-ai/codebuddy-code/bin/codebuddy`). */
export function locateCodeBuddyScript(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env.CODEBUDDY_CLI
  if (override && isFile(override)) return override
  const candidates: string[] = []
  const appData = env.APPDATA
  if (appData) {
    candidates.push(join(appData, "npm", "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"))
  }
  for (const dir of pathDirs(env)) {
    candidates.push(join(dir, "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"))
    candidates.push(join(dirname(dir), "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"))
  }
  return candidates.find(isFile)
}

/** Resolve everything a CodeBuddy CodeBuddy session needs, or explain what is missing. */
export function resolveCodeBuddyRuntime(env: NodeJS.ProcessEnv = process.env): RuntimeResolution {
  const script = locateCodeBuddyScript(env)
  if (script === undefined) {
    return {
      error:
        "未找到 CodeBuddy CLI（@tencent-ai/codebuddy-code）。请执行 `npm install -g @tencent-ai/codebuddy-code`，" +
        "在终端运行 `codebuddy` 并输入 `/login` 完成登录，或设置环境变量 CODEBUDDY_CLI 指向 bin/codebuddy。",
    }
  }
  const node = locateNode(env)
  if (node === undefined) {
    return {
      error:
        "未找到可运行 CodeBuddy CLI 启动脚本的 node。请安装 Node.js 并确保 node 在 PATH 中，" +
        "或设置环境变量 CLI_BRIDGE_NODE 指向 node 可执行文件。",
    }
  }
  return { runtime: { node, script } }
}

/** Whether a path exists; used by tests and diagnostics. */
export function exists(path: string): boolean {
  return existsSync(path)
}
