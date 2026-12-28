import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"

// Both entry points live one directory below the same local package.
export const stateDir = fileURLToPath(new URL("../.state/", import.meta.url))
export const ids = ["doubao-cli", "codebuddy-cli"] as const
export type Id = typeof ids[number]
export type Options = { enabled: boolean; script: string }
export type Settings = { first: Id; providers: Record<Id, Options> }
export function defaults(): Settings {
  return { first: ids[0], providers: {
    "doubao-cli": { enabled: true, script: "" },
    "codebuddy-cli": { enabled: true, script: "" },
  } }
}
export function validScript(id: Id, script: string) {
  if (!script) return true
  if (!isAbsolute(script) || /^[\\/]{2}/.test(script)) return false
  try {
    const path = realpathSync(script)
    const root = dirname(dirname(path))
    const [pkg, entry] = id === ids[0] ? ["@bytedance/doubao-cli", "scripts/run.cjs"] : ["@tencent-ai/codebuddy-code", "bin/codebuddy"]
    return relative(root, path).replaceAll("\\", "/") === entry && statSync(path).isFile() &&
      JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name === pkg
  } catch { return false }
}
export function settingsFrom(value: Settings, validate = true): Settings {
  if (!ids.includes(value?.first)) throw Error("排序无效")
  const clean = defaults()
  clean.first = value.first
  for (const id of ids) {
    const item = value.providers?.[id]
    if (typeof item?.enabled !== "boolean" || typeof item.script !== "string") throw Error("设置无效")
    const script = item.script.trim()
    if (validate && !validScript(id, script)) throw Error("请选择对应官方 CLI 包内的启动脚本")
    clean.providers[id] = { enabled: item.enabled, script: script ? resolve(script) : "" }
  }
  return clean
}
export function readState<T>(key: string, fallback: T, dir = stateDir): T {
  try { return JSON.parse(readFileSync(join(dir, key + ".json"), "utf8")) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback
    throw Error("本地状态无法读取")
  }
}
export function saveState(key: string, value: unknown, dir = stateDir) {
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `${key}.${randomUUID()}.tmp`)
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" })
  renameSync(tmp, join(dir, key + ".json"))
}
export function loadSettings(dir = stateDir) {
  return settingsFrom(readState("settings", defaults(), dir), false)
}
export type Refresh = { request: string; at: number }
export function pending(id: Id, dir = stateDir) {
  const task = readState<Refresh | null>(id + "-request", null, dir)
  if (!task || !task.request || !(Math.abs(Date.now() - task.at) < 60000)) return
  if (readState<Refresh | null>(id + "-reply", null, dir)?.request !== task.request) return task
}
