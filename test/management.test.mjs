import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync } from "node:fs"
import { resolve } from "node:path"
import { randomUUID } from "node:crypto"
import { server } from "../service/server.ts"
import { defaults, loadSettings, pending, saveState, settingsFrom, validScript } from "../src/management.ts"
import { linkPanel } from "../src/panel-link.ts"
import { PROVIDER_PROFILES } from "../src/profiles.ts"
import { BridgeManager } from "../src/bridge.ts"

function temp() {
  const root = resolve(import.meta.dirname, "../../tmp")
  mkdirSync(root, { recursive: true })
  return mkdtempSync(resolve(root, "panel-"))
}
async function api(t, dir) {
  const token = randomUUID()
  const app = server(token, dir)
  await new Promise(done => app.listen(0, "127.0.0.1", done))
  t.after(() => app.close())
  return async (path, method = "GET", data, auth = token) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}${path}`, {
      method, headers: { authorization: `Bearer ${auth}` }, body: JSON.stringify(data),
    })
    return [res.status, await res.json()]
  }
}
test("local service authenticates health and exposes only fixed operations", async t => {
  assert.throws(() => server(""))
  const req = await api(t, temp())
  assert.equal((await req("/health", "GET", undefined, "wrong"))[0], 401)
  assert.equal((await req("/health"))[0], 200)
  assert.equal((await req("/refresh/other", "POST"))[0], 404)
  assert.equal((await req("/refresh/codebuddy-cli", "POST"))[0], 409)
})
test("settings survive restart, reject stale writes, invalid paths and disabled refresh, then reset", async t => {
  const dir = temp()
  const req = await api(t, dir)
  const previous = defaults()
  const settings = defaults()
  settings.first = "codebuddy-cli"
  const row = settings.providers["doubao-cli"]
  row.enabled = false
  row.script = process.execPath
  assert.equal((await req("/settings", "PUT", { previous, settings }))[0], 400)
  row.script = ""
  assert.equal((await req("/settings", "PUT", { previous, settings }))[0], 200)
  const again = await api(t, dir)
  assert.deepEqual((await again("/state"))[1].settings, settings)
  assert.equal((await again("/settings", "PUT", { previous, settings }))[0], 409)
  assert.equal((await again("/refresh/doubao-cli", "POST"))[0], 409)
  assert.equal((await again("/settings", "PUT", { previous: settings, settings: previous }))[0], 200)
  assert.deepEqual(loadSettings(dir), previous)
  assert.throws(() => settingsFrom({ ...previous, first: "unknown" }))
  assert.equal(validScript("codebuddy-cli", "../bin/codebuddy"), false)
})
test("refresh is correlated, coalesced, isolated and fails visibly with old cache", async t => {
  const dir = temp()
  const req = await api(t, dir)
  const id = "codebuddy-cli"
  const opts = defaults().providers[id]
  saveState(id, { options: opts }, dir)
  const [, task] = await req("/refresh/" + id, "POST")
  assert.deepEqual((await req("/refresh/" + id, "POST"))[1], task)
  assert.equal(pending("doubao-cli", dir), undefined)
  let calls = 0
  const bridge = {
    catalogStatus: { count: 20, fetched: 100, error: "" },
    async refreshModels(force) {
      assert.equal(force, true)
      calls++
      this.catalogStatus.error = "需要在官方 CLI 登录"
      return false
    }
  }
  const link = linkPanel(id, opts, "sample", bridge, assert.fail, dir)
  t.after(link.close)
  const row = (await req("/state"))[1].rows[1]
  assert.equal(row.reply.request, task.request)
  assert.equal(row.reply.error, "需要在官方 CLI 登录")
  assert.equal(row.status.count, 20)
  assert.equal(row.status.fetched, 100)
  assert.equal(calls, 1)
  saveState(id + "-request", { request: "old", at: Date.now() - 61000 }, dir)
  assert.equal(pending(id, dir), undefined)
})
test("real directory discovery via panel service and file notification", {skip: process.env.BRIDGE_LIVE !== "1"}, async t => {
  const dir = temp()
  const req = await api(t, dir)
  for (const profile of PROVIDER_PROFILES) {
    const { runtime } = profile.resolveRuntime()
    assert.ok(runtime && validScript(profile.id, runtime.script))
    const bridge = new BridgeManager({ profile, runtime, directory: dir, storage: { set: async () => {} }, log: () => {} })
    const link = linkPanel(profile.id, defaults().providers[profile.id], runtime.script, bridge, assert.fail, dir)
    t.after(link.close)
    const [, task] = await req("/refresh/" + profile.id, "POST")
    const end = Date.now() + 45000
    while (pending(profile.id, dir) && Date.now() < end) await new Promise(done => setTimeout(done, 200))
    const row = (await req("/state"))[1].rows.find(r => r.id === profile.id)
    assert.equal(row.reply?.request, task.request)
    assert.equal(row.reply.error, "")
    assert.ok(row.status.fetched >= task.at && row.status.count > 0)
    console.log(profile.id, row.status.count)
    await bridge.disposeAll()
  }
})
