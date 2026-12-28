// service/server.ts
import { createServer } from "node:http";
import { randomUUID as randomUUID2 } from "node:crypto";

// src/management.ts
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
var stateDir = fileURLToPath(new URL("../.state/", import.meta.url));
var ids = ["doubao-cli", "codebuddy-cli"];
function defaults() {
  return { first: ids[0], providers: {
    "doubao-cli": { enabled: true, script: "" },
    "codebuddy-cli": { enabled: true, script: "" }
  } };
}
function validScript(id, script) {
  if (!script) return true;
  if (!isAbsolute(script) || /^[\\/]{2}/.test(script)) return false;
  try {
    const path = realpathSync(script);
    const root = dirname(dirname(path));
    const [pkg, entry] = id === ids[0] ? ["@bytedance/doubao-cli", "scripts/run.cjs"] : ["@tencent-ai/codebuddy-code", "bin/codebuddy"];
    return relative(root, path).replaceAll("\\", "/") === entry && statSync(path).isFile() && JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name === pkg;
  } catch {
    return false;
  }
}
function settingsFrom(value, validate = true) {
  if (!ids.includes(value?.first)) throw Error("\u6392\u5E8F\u65E0\u6548");
  const clean = defaults();
  clean.first = value.first;
  for (const id of ids) {
    const item = value.providers?.[id];
    if (typeof item?.enabled !== "boolean" || typeof item.script !== "string") throw Error("\u8BBE\u7F6E\u65E0\u6548");
    const script = item.script.trim();
    if (validate && !validScript(id, script)) throw Error("\u8BF7\u9009\u62E9\u5BF9\u5E94\u5B98\u65B9 CLI \u5305\u5185\u7684\u542F\u52A8\u811A\u672C");
    clean.providers[id] = { enabled: item.enabled, script: script ? resolve(script) : "" };
  }
  return clean;
}
function readState(key, fallback, dir = stateDir) {
  try {
    return JSON.parse(readFileSync(join(dir, key + ".json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw Error("\u672C\u5730\u72B6\u6001\u65E0\u6CD5\u8BFB\u53D6");
  }
}
function saveState(key, value, dir = stateDir) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${key}.${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify(value), { mode: 384, flag: "wx" });
  renameSync(tmp, join(dir, key + ".json"));
}
function loadSettings(dir = stateDir) {
  return settingsFrom(readState("settings", defaults(), dir), false);
}
function pending(id, dir = stateDir) {
  const task = readState(id + "-request", null, dir);
  if (!task || !task.request || !(Math.abs(Date.now() - task.at) < 6e4)) return;
  if (readState(id + "-reply", null, dir)?.request !== task.request) return task;
}

// service/server.ts
function server(token, dir = stateDir) {
  if (!token) throw Error("\u7F3A\u5C11\u5BBF\u4E3B\u6388\u6743");
  return createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, {});
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, { ok: true });
      if (req.method === "GET" && req.url === "/state") {
        const settings = loadSettings(dir);
        return send(200, { settings, rows: ids.map((id2) => ({
          id: id2,
          status: readState(id2, null, dir),
          reply: readState(id2 + "-reply", null, dir),
          pending: pending(id2, dir)
        })) });
      }
      if (req.method === "PUT" && req.url === "/settings") {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 8192) return send(413, {});
        }
        const data = JSON.parse(body);
        if (JSON.stringify(data.previous) !== JSON.stringify(loadSettings(dir))) return send(409, { error: "\u8BBE\u7F6E\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6" });
        const settings = settingsFrom(data.settings);
        saveState("settings", settings, dir);
        return send(200, settings);
      }
      const id = ids.find((id2) => req.url === "/refresh/" + id2);
      if (req.method === "POST" && id) {
        const options = loadSettings(dir).providers[id];
        if (!options.enabled) return send(409, { error: "\u8BF7\u5148\u542F\u7528\u8BE5 CLI" });
        const active = readState(id, null, dir);
        if (!active || active.options.script !== options.script) return send(409, { error: "\u8BF7\u5148\u91CD\u65B0\u52A0\u8F7D\u63D0\u4F9B\u5546\u63D2\u4EF6" });
        const task = pending(id, dir) ?? { request: randomUUID2(), at: Date.now() };
        saveState(id + "-request", task, dir);
        return send(202, task);
      }
      send(404, {});
    } catch (err) {
      send(400, { error: err instanceof Error && err.message.startsWith("\u8BF7\u9009\u62E9") ? err.message : "\u914D\u7F6E\u6216\u672C\u5730\u72B6\u6001\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u8DEF\u5F84\u53CA\u5199\u5165\u6743\u9650" });
    }
  });
}
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
if (port) server(process.env.OPENCHAMBER_SERVICE_TOKEN ?? "").listen(port, "127.0.0.1");
export {
  server
};
