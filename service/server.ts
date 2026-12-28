import { createServer } from "node:http"
import { randomUUID } from "node:crypto"
import { ids, loadSettings, pending, readState, saveState, settingsFrom, stateDir } from "../src/management.ts"

export function server(token: string, dir = stateDir) {
  if (!token) throw Error("缺少宿主授权")
  return createServer(async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      res.end(JSON.stringify(value))
    }
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, {})
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, { ok: true })
      if (req.method === "GET" && req.url === "/state") {
        const settings = loadSettings(dir)
        return send(200, { settings, rows: ids.map(id => ({
          id, status: readState(id, null, dir), reply: readState(id + "-reply", null, dir),
          pending: pending(id, dir),
        })) })
      }
      if (req.method === "PUT" && req.url === "/settings") {
        let body = ""
        req.setEncoding("utf8")
        for await (const chunk of req) {
          body += chunk
          if (body.length > 8192) return send(413, {})
        }
        const data = JSON.parse(body)
        if (JSON.stringify(data.previous) !== JSON.stringify(loadSettings(dir))) return send(409, { error: "设置已变化，请重新读取" })
        const settings = settingsFrom(data.settings)
        saveState("settings", settings, dir)
        return send(200, settings)
      }
      const id = ids.find(id => req.url === "/refresh/" + id)
      if (req.method === "POST" && id) {
        const options = loadSettings(dir).providers[id]
        if (!options.enabled) return send(409, { error: "请先启用该 CLI" })
        const active = readState<{options:typeof options} | null>(id, null, dir)
        if (!active || active.options.script !== options.script) return send(409, { error: "请先重新加载提供商插件" })
        const task = pending(id, dir) ?? { request: randomUUID(), at: Date.now() }
        saveState(id + "-request", task, dir)
        return send(202, task)
      }
      send(404, {})
    } catch (err) {
      send(400, { error: err instanceof Error && err.message.startsWith("请选择") ? err.message : "配置或本地状态无效，请检查路径及写入权限" })
    }
  })
}

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT)
if (port) server(process.env.OPENCHAMBER_SERVICE_TOKEN ?? "").listen(port, "127.0.0.1")
