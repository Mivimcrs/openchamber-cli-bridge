import { unwatchFile, watchFile } from "node:fs"
import { join } from "node:path"
import { pending, saveState, stateDir, type Id, type Options } from "./management.ts"
import type { BridgeManager } from "./bridge.ts"

export function linkPanel(id: Id, options: Options, script: string | undefined, bridge: BridgeManager,
  warn: (message: string) => void, dir = stateDir) {
  let closed = false
  let busy = false
  function publish() {
    if (closed) return
    try {
      saveState(id, { ...bridge.catalogStatus, script, options, observed: Date.now() }, dir)
    } catch { warn("面板状态写入失败") }
  }
  const file = join(dir, id + "-request.json")
  async function check() {
    if (closed || busy) return
    busy = true
    try {
      const task = pending(id, dir)
      if (!task) return
      await bridge.refreshModels(true)
      if (closed) return
      publish()
      if (pending(id, dir)?.request === task.request) {
        saveState(id + "-reply", { ...task, error: bridge.catalogStatus.error }, dir)
      }
    } catch { warn("面板刷新请求处理失败") }
    finally { busy = false }
  }
  publish()
  try { watchFile(file, { persistent: false, interval: 1200 }, check) }
  catch { warn("无法监听面板刷新请求") }
  void check()
  return { publish, close() { closed = true; unwatchFile(file, check) } }
}
