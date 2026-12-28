import { connectHost } from "@openchamber/sdk"

const host = connectHost()
const $ = s => document.querySelector(s)
const notice = text => { $("#notice").textContent = text }
const names = { "doubao-cli": "豆包 CLI", "codebuddy-cli": "CodeBuddy CLI" }
let saved, dirty = false
async function request(method, path, payload) {
  const result = await host.serviceRequest({ method, path, ...(payload ? { body: JSON.stringify(payload) } : {}) })
  const data = JSON.parse(result.body || "{}")
  if (result.status >= 400) throw Error(data.error || "本地服务请求失败")
  return data
}
function describe(section, row) {
  const s = row.status
  const options = saved.providers[row.id]
  section.querySelector("strong").textContent = !options.enabled ? "已设为停用" :
    !s ? "等待插件加载" : `${s.count} 个模型${s.error ? " · 刷新失败" : " · 缓存"}`
  section.querySelector(".time").textContent = s?.fetched ? "上次成功 " + new Date(s.fetched).toLocaleString() : "暂无成功记录"
  section.querySelector(".path").textContent = "上次路径：" + (s?.script || "未检测到")
  section.querySelector("output").textContent = s?.error || (options.enabled && s && options.script !== s.options.script ? "路径待重载" : "")
  section.querySelector("button").disabled = !options.enabled || !s
}
async function refresh(section, id) {
  const button = section.querySelector("button")
  const message = section.querySelector("output")
  button.disabled = true
  message.textContent = "等待插件确认…"
  try {
    const task = await request("POST", "/refresh/" + id)
    while (Date.now() - task.at < 60000 && section.isConnected) {
      await new Promise(resolve => setTimeout(resolve, 1200))
      const row = (await request("GET", "/state")).rows.find(r => r.id === id)
      if (row.reply?.request === task.request) {
        describe(section, row)
        message.textContent = row.reply.error || "已确认刷新"
        return
      }
    }
    message.textContent = "未收到确认，请检查插件是否加载并与面板共用目录。"
  } catch (e) { message.textContent = e.message }
  finally { button.disabled = false }
}
async function load() {
  try {
    const { settings, rows } = await request("GET", "/state")
    saved = settings
    dirty = false
    $("#first").value = saved.first
    $("main").replaceChildren()
    for (const row of rows.sort((a,b) => Number(b.id === saved.first) - Number(a.id === saved.first))) {
      const section = $("template").content.firstElementChild.cloneNode(true)
      section.dataset.id = row.id
      section.querySelector("h2").textContent = names[row.id]
      section.querySelector("[type=checkbox]").checked = saved.providers[row.id].enabled
      section.querySelector("[type=text]").value = saved.providers[row.id].script
      section.querySelector(".hint").textContent = "官方包入口：" + (row.id === "doubao-cli" ? "scripts/run.cjs" : "bin/codebuddy")
      section.querySelector("button").onclick = () => refresh(section, row.id)
      describe(section, row)
      $("main").append(section)
    }
    $("fieldset").disabled = false
    notice("")
    return true
  } catch { notice("无法连接。请在扩展设置中允许本地服务，再重新读取。") }
}
$("#form").oninput = () => { dirty = true; notice("更改尚未保存") }
$("#read").onclick = () => {
  if (dirty && $("#read").textContent !== "放弃更改并读取") {
    $("#read").textContent = "放弃更改并读取"
    return notice("再次点击将放弃未保存的更改。")
  }
  $("#read").textContent = "重新读取"
  load()
}
$("#reset").onclick = () => {
  $("#first").value = "doubao-cli"
  document.querySelectorAll("[type=checkbox]").forEach(el => el.checked = true)
  document.querySelectorAll("[type=text]").forEach(el => el.value = "")
  dirty = true
  notice("已填入默认设置，保存后生效。")
}
$("#form").onsubmit = async event => {
  event.preventDefault()
  const settings = { first: $("#first").value, providers: {} }
  for (const section of document.querySelectorAll("section")) {
    settings.providers[section.dataset.id] = { enabled: section.querySelector("[type=checkbox]").checked, script: section.querySelector("[type=text]").value }
  }
  try {
    await request("PUT", "/settings", { previous: saved, settings })
    if (await load()) notice("已保存。启停和路径将在插件下次加载时生效。")
  } catch (e) { notice(e.message) }
}
let started = false
host.onReady(ctx => {
  document.body.dataset.theme = ctx.theme.mode
  if (!started) { started = true; load() }
})
