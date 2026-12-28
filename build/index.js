// src/index.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { Model, Plugin, Provider } from "@opencode/plugin/effect";
import { Cause, Effect, Exit, Fiber, Stream } from "effect";

// src/acp.ts
import { spawn } from "node:child_process";

// src/config.ts
import { readFileSync } from "node:fs";
var PLUGIN_ID = "openchamber-cli-bridge";
var PACKAGE_NAME = "openchamber-cli-bridge";
var PROVIDER_ID = "doubao-cli";
var PROVIDER_NAME = "\u8C46\u5305 CLI";
var PROVIDER_PACKAGE = `aisdk:${PACKAGE_NAME}`;
function packageVersion() {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}
var CLIENT_INFO = { name: PACKAGE_NAME, title: "OpenChamber CLI Bridge", version: packageVersion() };
var SESSION_HEADER = "x-opencode-session-id";
var KIND_HEADER = "x-opencode-cli-bridge-kind";
var ROUTE_HEADER = "x-opencode-cli-bridge-generation";
var MESSAGES_OPTION = "messages";
var DEFAULT_PERMISSION_MODE = "ask_risky";
var ALLOWED_PERMISSION_MODES = ["ask_risky", "ask_always"];
function resolvePermissionModeFor(allowed, fallback, envName, env = process.env) {
  const raw = env[envName]?.trim();
  if (!raw) return { mode: fallback };
  if (allowed.includes(raw)) return { mode: raw };
  return { mode: fallback, rejected: raw };
}
var PLACEHOLDER_MODEL_ID = "doubao-cli-not-installed";
var PLACEHOLDER_TEXT = "\u672A\u68C0\u6D4B\u5230\u53EF\u7528\u7684\u8C46\u5305 CLI\uFF08@bytedance/doubao-cli\uFF09\u3002\u8BF7\u5148\u6267\u884C `npm install -g @bytedance/doubao-cli`\uFF0C\u5728\u7EC8\u7AEF\u8FD0\u884C `doubao login` \u5B8C\u6210\u767B\u5F55\uFF0C\u7136\u540E\u91CD\u8F7D OpenCode \u6216\u91CD\u542F\u670D\u52A1\u3002\u672C\u63D2\u4EF6\u4E0D\u8BFB\u53D6\u3001\u4E0D\u4FDD\u5B58\u4EFB\u4F55\u767B\u5F55\u51ED\u636E\u3002";
var UNAVAILABLE_MODEL_ID = "doubao-cli-models-unavailable";
var UNAVAILABLE_MODEL_NAME = "\u8C46\u5305 CLI \u672A\u83B7\u53D6\u5230\u6A21\u578B \u2014 \u9009\u62E9\u67E5\u770B\u4FEE\u590D\u65B9\u6CD5";
var DOUBAO_LOGIN_HINT = "\u63D0\u793A\uFF1A\u8C46\u5305 CLI \u767B\u5F55\u53EF\u80FD\u5DF2\u5931\u6548\u3002\u8BF7\u5728\u7EC8\u7AEF\u8FD0\u884C `doubao auth status` \u67E5\u770B\u767B\u5F55\u72B6\u6001\uFF0C\u5FC5\u8981\u65F6\u6267\u884C `doubao login` \u91CD\u65B0\u767B\u5F55\uFF1B\u672C\u63D2\u4EF6\u4E0D\u8BFB\u53D6\u767B\u5F55\u51ED\u636E\u3002";
var CODEBUDDY_LOGIN_HINT = "\u63D0\u793A\uFF1ACodeBuddy CLI \u9700\u8981\u767B\u5F55\u3002\u8BF7\u5728\u7EC8\u7AEF\u8FD0\u884C `codebuddy`\uFF0C\u8F93\u5165 `/login` \u5B8C\u6210\u6D4F\u89C8\u5668\u6388\u6743\u540E\u91CD\u8BD5\uFF1B\u672C\u63D2\u4EF6\u4E0D\u8BFB\u53D6\u767B\u5F55\u51ED\u636E\u3002";
function genericUnavailableText(toolLabel, checkCommand, loginCommand, refreshCommand, detail) {
  const reason = detail && detail.trim().length > 0 ? `

\u6700\u8FD1\u4E00\u6B21\u9519\u8BEF\uFF1A${detail.trim().slice(0, 400)}` : "";
  return `\u672A\u80FD\u4ECE ${toolLabel} \u83B7\u53D6\u6A21\u578B\u5217\u8868\u3002\u5E38\u89C1\u539F\u56E0\u662F\u5C1A\u672A\u767B\u5F55\u6216\u767B\u5F55\u5DF2\u5931\u6548\u3002\u8BF7\u5728\u7EC8\u7AEF${checkCommand ? `\u8FD0\u884C ${checkCommand} \u68C0\u67E5\u767B\u5F55\u72B6\u6001\uFF0C\u5FC5\u8981\u65F6` : ""}\u8FD0\u884C ${loginCommand} \u91CD\u65B0\u767B\u5F55\uFF0C\u7136\u540E\u6267\u884C ${refreshCommand} \u6216\u91CD\u542F OpenCode\u3002\u672C\u63D2\u4EF6\u4E0D\u8BFB\u53D6\u3001\u4E0D\u4FDD\u5B58\u4EFB\u4F55\u767B\u5F55\u51ED\u636E\u3002` + reason;
}
function unavailableModelText(detail) {
  return genericUnavailableText(
    "\u8C46\u5305 CLI",
    "`doubao auth status`",
    "`doubao login`",
    "`/doubao-refresh-models`",
    detail
  );
}
function withLoginHint(message, hint = DOUBAO_LOGIN_HINT) {
  if (/doubao login/i.test(message)) return message;
  const looksLikeAuth = /未登录|登录.{0,8}(失效|过期|失败|required)|未授权|unauthoriz|401|authentication|not logged in|login required|credential|token.{0,8}(expired|invalid)/i.test(
    message
  );
  if (!looksLikeAuth) return message;
  return `${message}
${hint}`;
}
function parseKind(value) {
  switch (value) {
    case "primary":
    case "compaction":
    case "title":
    case "generate":
      return value;
    default:
      return void 0;
  }
}

// src/runtime.ts
import { existsSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
function pathDirs(env) {
  const raw = env.PATH ?? env.Path ?? "";
  return raw.split(delimiter).filter((dir) => dir.length > 0);
}
function locateNode(env = process.env) {
  const override = env.CLI_BRIDGE_NODE;
  if (override && isFile(override)) return override;
  const names = process.platform === "win32" ? ["node.exe", "node.cmd"] : ["node"];
  for (const dir of pathDirs(env)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (isFile(candidate)) return candidate;
    }
  }
  if (/^node(\.exe)?$/i.test(process.execPath)) return process.execPath;
  return void 0;
}
function locateDoubaoScript(env = process.env) {
  const override = env.DOUBAO_CLI;
  if (override && isFile(override)) return override;
  const candidates = [];
  const appData = env.APPDATA;
  if (appData) {
    candidates.push(join(appData, "npm", "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"));
  }
  for (const dir of pathDirs(env)) {
    candidates.push(join(dir, "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"));
    candidates.push(join(dirname(dir), "node_modules", "@bytedance", "doubao-cli", "scripts", "run.cjs"));
  }
  return candidates.find(isFile);
}
function resolveRuntime(env = process.env) {
  const script = locateDoubaoScript(env);
  if (script === void 0) {
    return {
      error: "\u672A\u627E\u5230\u8C46\u5305 CLI\uFF08@bytedance/doubao-cli\uFF09\u3002\u8BF7\u6267\u884C `npm install -g @bytedance/doubao-cli`\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF DOUBAO_CLI \u6307\u5411 scripts/run.cjs\u3002"
    };
  }
  const node = locateNode(env);
  if (node === void 0) {
    return {
      error: "\u672A\u627E\u5230\u53EF\u8FD0\u884C\u8C46\u5305 CLI \u542F\u52A8\u811A\u672C\u7684 node\u3002\u8BF7\u5B89\u88C5 Node.js \u5E76\u786E\u4FDD node \u5728 PATH \u4E2D\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF CLI_BRIDGE_NODE \u6307\u5411 node \u53EF\u6267\u884C\u6587\u4EF6\u3002"
    };
  }
  return { runtime: { node, script } };
}
function locateCodeBuddyScript(env = process.env) {
  const override = env.CODEBUDDY_CLI;
  if (override && isFile(override)) return override;
  const candidates = [];
  const appData = env.APPDATA;
  if (appData) {
    candidates.push(join(appData, "npm", "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"));
  }
  for (const dir of pathDirs(env)) {
    candidates.push(join(dir, "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"));
    candidates.push(join(dirname(dir), "node_modules", "@tencent-ai", "codebuddy-code", "bin", "codebuddy"));
  }
  return candidates.find(isFile);
}
function resolveCodeBuddyRuntime(env = process.env) {
  const script = locateCodeBuddyScript(env);
  if (script === void 0) {
    return {
      error: "\u672A\u627E\u5230 CodeBuddy CLI\uFF08@tencent-ai/codebuddy-code\uFF09\u3002\u8BF7\u6267\u884C `npm install -g @tencent-ai/codebuddy-code`\uFF0C\u5728\u7EC8\u7AEF\u8FD0\u884C `codebuddy` \u5E76\u8F93\u5165 `/login` \u5B8C\u6210\u767B\u5F55\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF CODEBUDDY_CLI \u6307\u5411 bin/codebuddy\u3002"
    };
  }
  const node = locateNode(env);
  if (node === void 0) {
    return {
      error: "\u672A\u627E\u5230\u53EF\u8FD0\u884C CodeBuddy CLI \u542F\u52A8\u811A\u672C\u7684 node\u3002\u8BF7\u5B89\u88C5 Node.js \u5E76\u786E\u4FDD node \u5728 PATH \u4E2D\uFF0C\u6216\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF CLI_BRIDGE_NODE \u6307\u5411 node \u53EF\u6267\u884C\u6587\u4EF6\u3002"
    };
  }
  return { runtime: { node, script } };
}

// src/profiles.ts
var DOUBAO_PROFILE = {
  id: PROVIDER_ID,
  name: PROVIDER_NAME,
  toolLabel: "\u8C46\u5305 CLI",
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
  missingModel: { id: PLACEHOLDER_MODEL_ID, name: "\u672A\u68C0\u6D4B\u5230\u8C46\u5305 CLI \u2014 \u9009\u62E9\u67E5\u770B\u4FEE\u590D\u65B9\u6CD5", text: PLACEHOLDER_TEXT },
  unavailableModel: { id: UNAVAILABLE_MODEL_ID, name: UNAVAILABLE_MODEL_NAME, text: unavailableModelText },
  refreshCommand: "doubao-refresh-models",
  catalogKey: "cli-bridge/doubao-cli/catalog",
  sessionKeyPrefix: "cli-bridge/doubao-cli/session/",
  resolveRuntime: (env) => resolveRuntime(env),
  launchArgs: (cwd, mode) => ["acp", "serve", "--permission-mode", mode, "-C", cwd],
  toolName: () => void 0
};
var CODEBUDDY_PROVIDER_ID = "codebuddy-cli";
var CODEBUDDY_PROVIDER_NAME = "CodeBuddy CLI";
var CODEBUDDY_PERMISSION_ACTION = "codebuddy-cli";
var CODEBUDDY_DEFAULT_PERMISSION_MODE = "default";
var CODEBUDDY_ALLOWED_PERMISSION_MODES = ["default", "plan"];
var CODEBUDDY_PLACEHOLDER_MODEL_ID = "codebuddy-cli-not-installed";
var CODEBUDDY_UNAVAILABLE_MODEL_ID = "codebuddy-cli-models-unavailable";
var CODEBUDDY_PROFILE = {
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
    name: "\u672A\u68C0\u6D4B\u5230 CodeBuddy CLI \u2014 \u9009\u62E9\u67E5\u770B\u4FEE\u590D\u65B9\u6CD5",
    text: "\u672A\u68C0\u6D4B\u5230\u53EF\u7528\u7684 CodeBuddy CLI\uFF08@tencent-ai/codebuddy-code\uFF09\u3002\u8BF7\u5148\u6267\u884C `npm install -g @tencent-ai/codebuddy-code`\uFF0C\u5728\u7EC8\u7AEF\u8FD0\u884C `codebuddy` \u5E76\u8F93\u5165 `/login` \u5B8C\u6210\u767B\u5F55\uFF0C\u7136\u540E\u91CD\u8F7D OpenCode \u6216\u91CD\u542F\u670D\u52A1\u3002\u672C\u63D2\u4EF6\u4E0D\u8BFB\u53D6\u3001\u4E0D\u4FDD\u5B58\u4EFB\u4F55\u767B\u5F55\u51ED\u636E\u3002"
  },
  unavailableModel: {
    id: CODEBUDDY_UNAVAILABLE_MODEL_ID,
    name: "CodeBuddy CLI \u672A\u83B7\u53D6\u5230\u6A21\u578B \u2014 \u9009\u62E9\u67E5\u770B\u4FEE\u590D\u65B9\u6CD5",
    text: (detail) => genericUnavailableText(
      "CodeBuddy CLI",
      void 0,
      "`codebuddy` \u5E76\u8F93\u5165 `/login`",
      "`/codebuddy-refresh-models`",
      detail
    )
  },
  refreshCommand: "codebuddy-refresh-models",
  catalogKey: "cli-bridge/codebuddy-cli/catalog",
  sessionKeyPrefix: "cli-bridge/codebuddy-cli/session/",
  resolveRuntime: (env) => resolveCodeBuddyRuntime(env),
  launchArgs: (_cwd, mode) => ["--acp", "--permission-mode", mode],
  toolName: (update) => {
    const meta = update._meta;
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return void 0;
    const name = meta["codebuddy.ai/toolName"];
    return typeof name === "string" && name.length > 0 ? name : void 0;
  }
};
var PROVIDER_PROFILES = [DOUBAO_PROFILE, CODEBUDDY_PROFILE];

// src/acp.ts
var CONTROL_TIMEOUT_MS = 6e4;
var AcpClient = class {
  options;
  child;
  starting;
  nextId = 1;
  pending = /* @__PURE__ */ new Map();
  buffer = "";
  stderrTail = "";
  exited = false;
  disposed = false;
  /** Permission requests the CLI raised and this plugin declined (v0.1 never auto-allows). */
  declinedPermissions = 0;
  constructor(options) {
    this.options = options;
  }
  get pid() {
    return this.child?.pid;
  }
  get stderr() {
    return this.stderrTail;
  }
  /** Spawn the CLI and complete the ACP handshake. Safe to call more than once. */
  start() {
    this.starting ??= this.spawnAndInitialize();
    return this.starting;
  }
  get profile() {
    return this.options.profile ?? DOUBAO_PROFILE;
  }
  async spawnAndInitialize() {
    const profile = this.profile;
    const resolved = resolvePermissionModeFor(
      profile.allowedPermissionModes,
      profile.defaultPermissionMode ?? DEFAULT_PERMISSION_MODE,
      profile.permissionModeEnv
    );
    const mode = this.options.permissionMode ?? resolved.mode;
    const { runtime, cwd } = this.options;
    const env = { ...process.env };
    if (profile.id === "doubao-cli") env.DOUBAO_CLI_NO_UPDATE_CHECK = "1";
    const child = spawn(runtime.node, [runtime.script, ...profile.launchArgs(cwd, mode)], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this.onStdout(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4e3);
    });
    child.on("error", (error) => this.onProcessGone(`\u65E0\u6CD5\u542F\u52A8 ${profile.toolLabel}\uFF1A${error.message}`));
    child.on("exit", (code, signal) => this.onProcessGone(`${profile.toolLabel} \u8FDB\u7A0B\u5DF2\u9000\u51FA\uFF08code=${code ?? "null"}, signal=${signal ?? "null"}\uFF09`));
    try {
      const init = await this.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: CLIENT_INFO.name, title: CLIENT_INFO.title, version: CLIENT_INFO.version }
      });
      this.notify("notifications/initialized", {});
      const info = init?.agentInfo ?? {};
      return { name: typeof info.name === "string" ? info.name : void 0, version: typeof info.version === "string" ? info.version : void 0 };
    } catch (error) {
      await this.dispose();
      const message = error.message;
      const detail = stderrDetail(this.stderrTail);
      throw new Error(withLoginHint(message.includes(detail) ? message : `${message}${detail}`, profile.loginHint));
    }
  }
  onProcessGone(reason) {
    if (this.exited) return;
    this.exited = true;
    this.starting = void 0;
    const error = new Error(withLoginHint(`${reason}${stderrDetail(this.stderrTail)}`, this.profile.loginHint));
    for (const pending2 of this.pending.values()) {
      if (pending2.timer) clearTimeout(pending2.timer);
      pending2.reject(error);
    }
    this.pending.clear();
    if (!this.disposed) this.options.onExit?.(reason);
  }
  write(message) {
    const child = this.child;
    if (!child || this.exited || child.stdin.destroyed) return false;
    try {
      child.stdin.write(JSON.stringify(message) + "\n");
      return true;
    } catch {
      return false;
    }
  }
  onStdout(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length === 0) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.onMessage(message);
    }
  }
  onMessage(message) {
    if (!("method" in message) && ("result" in message || "error" in message) && this.pending.has(message.id)) {
      const pending2 = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (pending2.timer) clearTimeout(pending2.timer);
      if (message.error) {
        pending2.reject(
          new Error(withLoginHint(String(message.error.message ?? JSON.stringify(message.error)), this.profile.loginHint))
        );
      } else {
        pending2.resolve(message.result);
      }
      return;
    }
    if (message.method === "session/update" && message.params) {
      const sessionId = String(message.params.sessionId ?? "");
      const update = message.params.update;
      if (sessionId && update && typeof update === "object") {
        this.options.onUpdate?.(sessionId, update);
      }
      return;
    }
    if (message.method && message.id !== void 0 && message.id !== null) {
      this.answerAgentRequest(message.id, String(message.method), message.params);
    }
  }
  /**
   * Agent-to-client requests. `session/request_permission` is relayed through the
   * configured handler; without one, every ask is declined. Other requests are unsupported
   * because `initialize` advertises no fs or terminal capabilities.
   */
  answerAgentRequest(id, method, params) {
    if (method === "session/request_permission") {
      void this.answerPermission(id, params);
      return;
    }
    this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not supported: ${method}` } });
  }
  async answerPermission(id, params) {
    const handler = this.options.onPermissionRequest;
    if (!handler) {
      this.declinedPermissions += 1;
      this.write({ jsonrpc: "2.0", id, result: declineOutcome(params) });
      return;
    }
    let reply;
    try {
      reply = await handler(String(params?.sessionId ?? ""), params ?? {});
    } catch {
      reply = declineReply(params);
    }
    if (reply === void 0) return;
    const result = reply === "cancelled" ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: reply.optionId } };
    this.write({ jsonrpc: "2.0", id, result });
  }
  request(method, params, timeoutMs = CONTROL_TIMEOUT_MS) {
    return new Promise((resolve2, reject) => {
      const id = this.nextId++;
      if (!this.write({ jsonrpc: "2.0", id, method, params })) {
        reject(new Error(`${this.profile.toolLabel} \u672A\u8FD0\u884C\uFF0C\u65E0\u6CD5\u53D1\u9001 ${method}`));
        return;
      }
      const entry = { resolve: resolve2, reject };
      if (timeoutMs > 0) {
        ;
        entry.timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`${this.profile.toolLabel} \u8BF7\u6C42\u8D85\u65F6\uFF1A${method}`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
    });
  }
  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }
  /**
   * Open a new ACP session. The CLI intermittently answers `session/new` with
   * "所选权限模式不可用。" (observed on 2.41.1); a short retry on the same process recovers.
   */
  newSession(cwd) {
    return this.requestWithTransientRetry("session/new", { cwd, mcpServers: [] }, (result) => {
      const sessionId = String(result?.sessionId ?? "");
      if (!sessionId) throw new Error(`${this.profile.toolLabel} \u672A\u8FD4\u56DE\u4F1A\u8BDD ID`);
      return { sessionId, configOptions: result?.configOptions };
    });
  }
  /** Reopen a previously created ACP session in this process (`session/load`). */
  loadSession(sessionId, cwd) {
    return this.requestWithTransientRetry("session/load", { sessionId, cwd, mcpServers: [] }, (result) => {
      const loaded = String(result?.sessionId ?? sessionId);
      return { sessionId: loaded, configOptions: result?.configOptions };
    });
  }
  async requestWithTransientRetry(method, params, map) {
    let lastError;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        return map(await this.request(method, params));
      } catch (error) {
        lastError = error;
        const message = String(error?.message ?? error);
        const transient = /权限模式不可用|permission mode/i.test(message);
        if (!transient || attempt === 4 || this.exited) break;
        await new Promise((resolve2) => setTimeout(resolve2, 700 * attempt));
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
  async setModel(sessionId, modelId) {
    await this.request("session/set_model", { sessionId, modelId });
  }
  /** Change one select config option (e.g. `effort`); returns the CLI's reported config options. */
  async setConfigOption(sessionId, configId, value) {
    const result = await this.request("session/set_config_option", { sessionId, configId, value });
    return Array.isArray(result?.configOptions) ? result.configOptions : void 0;
  }
  prompt(sessionId, text) {
    return this.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, 0);
  }
  cancel(sessionId) {
    this.notify("session/cancel", { sessionId });
  }
  /** Kill the child and, on Windows, its whole process tree so no doubao.exe is orphaned. */
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.starting = void 0;
    const child = this.child;
    this.child = void 0;
    for (const pending2 of this.pending.values()) {
      if (pending2.timer) clearTimeout(pending2.timer);
      pending2.reject(new Error(`${this.profile.toolLabel} \u5DF2\u505C\u6B62`));
    }
    this.pending.clear();
    if (!child || this.exited || child.pid === void 0) return;
    this.exited = true;
    await killTree(child);
  }
};
function stderrDetail(stderrTail) {
  const detail = stderrTail.trim().split(/[\r\n]+/).map((line) => line.trim()).filter((line) => line.length > 0).slice(-3).join(" | ");
  return detail ? `\uFF1A${detail.slice(0, 500)}` : "";
}
function declineReply(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const reject = options.find((option) => option.kind === "reject_once" && typeof option.optionId === "string") ?? options.find((option) => option.kind === "reject_always" && typeof option.optionId === "string");
  return reject?.optionId ? { optionId: reject.optionId } : "cancelled";
}
function declineOutcome(params) {
  const reply = declineReply(params);
  return reply === "cancelled" ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId: reply.optionId } };
}
function killTree(child) {
  return new Promise((resolve2) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve2();
    };
    child.once("exit", finish);
    const timer = setTimeout(finish, 3e3);
    timer.unref?.();
    try {
      child.stdin.end();
    } catch {
    }
    if (process.platform === "win32" && child.pid !== void 0) {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", () => {
        try {
          child.kill();
        } catch {
        }
      });
      killer.once("exit", () => {
        setTimeout(finish, 500).unref?.();
      });
    } else {
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    }
  });
}

// src/convert.ts
var EMPTY_USAGE = {
  inputTokens: { total: void 0, noCache: void 0, cacheRead: void 0, cacheWrite: void 0 },
  outputTokens: { total: void 0, text: void 0, reasoning: void 0 }
};
function make() {
  let block;
  let counter = 0;
  let finished = false;
  function close() {
    if (!block) return [];
    const closed = { type: `${block.kind}-end`, id: block.id };
    block = void 0;
    return [closed];
  }
  function open(kind) {
    if (block?.kind === kind) return [];
    const parts = close();
    block = { kind, id: `${kind}-${++counter}` };
    parts.push({ type: `${kind}-start`, id: block.id });
    return parts;
  }
  return (event) => {
    if (finished) return [];
    switch (event.type) {
      case "text": {
        if (event.text.length === 0) return [];
        const parts = open("text");
        parts.push({ type: "text-delta", id: block.id, delta: event.text });
        return parts;
      }
      case "reasoning": {
        if (event.text.length === 0) return [];
        const parts = open("reasoning");
        parts.push({ type: "reasoning-delta", id: block.id, delta: event.text });
        return parts;
      }
      case "tool-call": {
        return [
          ...close(),
          {
            type: "tool-call",
            toolCallId: event.id,
            toolName: event.tool,
            input: JSON.stringify(event.input ?? {}),
            providerExecuted: true
          }
        ];
      }
      case "tool-result": {
        return [
          ...close(),
          {
            type: "tool-result",
            toolCallId: event.id,
            toolName: event.tool,
            result: event.text,
            isError: event.isError
          }
        ];
      }
      case "finish": {
        finished = true;
        return [...close(), { type: "finish", finishReason: { unified: event.reason, raw: event.raw }, usage: EMPTY_USAGE }];
      }
    }
  };
}
function finishReason(stopReason) {
  switch (stopReason) {
    case "end_turn":
    case "cancelled":
    case "refusal":
    case "max_turn_requests":
      return "stop";
    case "max_tokens":
      return "length";
    default:
      return "other";
  }
}

// src/bridge.ts
var CATALOG_VERSION = 2;
var CATALOG_TTL_MS = 6 * 60 * 60 * 1e3;
var MAX_CACHED_RESULTS = 50;
var CANCEL_GRACE_MS = 8e3;
var PERMISSION_ACTION = "doubao-cli";
var METADATA_INPUT_LIMIT = 2e3;
var RESOURCE_FIELDS = ["file_path", "path", "filePath", "command", "cmd", "url", "query", "pattern"];
var TERMINAL_TOOL_STATUS = /* @__PURE__ */ new Set(["completed", "failed"]);
function configValue(options, id) {
  const value = options?.find((option) => option.id === id)?.currentValue;
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
function codeBuddyModelName(name, credits) {
  if (typeof credits !== "string") return name;
  const rate = /^[x×](\d+(?:\.\d+)?)(?:\s+credits?)?$/i.exec(credits.trim())?.[1];
  if (!rate) return name;
  return `${name} \xB7 ${/^0+(?:\.0+)?$/.test(rate) ? "\u514D\u8D39" : `\u79EF\u5206 \xD7${rate}`}`;
}
async function discoverModels(runtime, cwd, profile = DOUBAO_PROFILE) {
  let latest = [];
  const acp = new AcpClient({
    runtime,
    cwd,
    profile,
    onUpdate: (_sessionId, update) => {
      if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
        latest = update.configOptions;
      }
    }
  });
  try {
    const agent = await acp.start();
    const session = await acp.newSession(cwd);
    const configOptions = session.configOptions ?? [];
    const modelOption = configOptions.find((option) => option.id === profile.modelConfigId);
    const models = [];
    if (profile.effortFromModelMeta) {
      for (const option of modelOption?.options ?? []) {
        const id = typeof option.value === "string" ? option.value : "";
        if (!id) continue;
        const name = typeof option.name === "string" && option.name.length > 0 ? option.name : id;
        const rawEfforts = option._meta?.effortOptions;
        const efforts = Array.isArray(rawEfforts) ? rawEfforts.map((entry) => entry && typeof entry === "object" && typeof entry.value === "string" ? String(entry.value) : "").filter((value) => value.length > 0) : [];
        models.push({ id, name: codeBuddyModelName(name, option._meta?.credits), efforts, defaultEffort: "enabled" });
      }
      return { models, agent };
    }
    const initialEffort = configOptions.find((option) => option.id === profile.effortConfigId);
    const currentModel = modelOption?.currentValue;
    for (const option of modelOption?.options ?? []) {
      const id = typeof option.value === "string" ? option.value : "";
      if (!id) continue;
      const name = typeof option.name === "string" && option.name.length > 0 ? option.name : id;
      let effort = id === currentModel ? initialEffort : void 0;
      if (effort === void 0) {
        latest = [];
        try {
          await acp.setModel(session.sessionId, id);
        } catch {
          models.push({ id, name, efforts: [] });
          continue;
        }
        if (latest.length === 0) await new Promise((resolve2) => setTimeout(resolve2, 150));
        effort = latest.find((entry) => entry.id === profile.effortConfigId);
      }
      const efforts = (effort?.options ?? []).map((entry) => typeof entry.value === "string" ? entry.value : "").filter((value) => value.length > 0);
      const defaultEffort = typeof effort?.currentValue === "string" && effort.currentValue.length > 0 ? effort.currentValue : void 0;
      models.push({ id, name, efforts, ...defaultEffort === void 0 ? {} : { defaultEffort } });
    }
    return { models, agent };
  } finally {
    await acp.dispose();
  }
}
var sharedCatalogs = /* @__PURE__ */ new Map();
function sharedFor(key) {
  let shared = sharedCatalogs.get(key);
  if (!shared) {
    shared = { models: [], fetched: 0, loaded: false, announced: false, announcedFailure: false, listeners: /* @__PURE__ */ new Set() };
    sharedCatalogs.set(key, shared);
  }
  return shared;
}
function validModel(model) {
  if (!model || typeof model !== "object") return false;
  const candidate = model;
  return typeof candidate.id === "string" && candidate.id.length > 0 && typeof candidate.name === "string" && Array.isArray(candidate.efforts) && candidate.efforts.every((value) => typeof value === "string");
}
var BridgeManager = class {
  options;
  profile;
  sessions = /* @__PURE__ */ new Map();
  shared;
  permissionMode;
  constructor(options) {
    this.options = options;
    this.profile = options.profile ?? DOUBAO_PROFILE;
    const envMode = resolvePermissionModeFor(
      this.profile.allowedPermissionModes,
      this.profile.defaultPermissionMode,
      this.profile.permissionModeEnv
    );
    this.permissionMode = options.permissionMode ?? envMode.mode;
    if (options.permissionMode === void 0 && envMode.rejected !== void 0) {
      this.log(`ignoring unsupported ${this.profile.permissionModeEnv}=${envMode.rejected}; using ${envMode.mode}`);
    }
    this.shared = sharedFor(`${this.profile.id}|${options.runtime?.script ?? "(no-runtime)"}`);
  }
  /** Subscribe to catalog changes that require the provider to be republished. */
  onCatalogChanged(listener) {
    this.shared.listeners.add(listener);
    return () => {
      this.shared.listeners.delete(listener);
    };
  }
  log(message) {
    this.options.log?.(message);
  }
  /** Models to publish for the provider right now. */
  get models() {
    if (!this.options.runtime) {
      return [{ id: this.profile.missingModel.id, name: this.profile.missingModel.name, efforts: [] }];
    }
    if (this.shared.models.length > 0) return this.shared.models;
    if (this.shared.discoveryError !== void 0) {
      return [{ id: this.profile.unavailableModel.id, name: this.profile.unavailableModel.name, efforts: [] }];
    }
    return [];
  }
  /** Ask the provider to rebuild from the current `models` (placeholder or catalog). */
  announce() {
    for (const listener of [...this.shared.listeners]) {
      try {
        listener();
      } catch {
      }
    }
  }
  get catalogStatus() {
    const error = this.shared.discoveryError;
    return {
      count: this.shared.models.length,
      fetched: this.shared.fetched,
      error: !this.options.runtime ? "\u672A\u627E\u5230 CLI \u6216 Node" : error === void 0 ? "" : /401|authentication required|登录/i.test(error) ? "\u9700\u8981\u5728\u5B98\u65B9 CLI \u767B\u5F55" : "\u6A21\u578B\u53D1\u73B0\u5931\u8D25"
    };
  }
  /** Load the cached catalog written by a previous activation, if it belongs to this CLI. */
  async loadCache() {
    const runtime = this.options.runtime;
    if (!runtime || this.shared.loaded) return;
    this.shared.loaded = true;
    try {
      const row = await this.options.storage.get(this.profile.catalogKey);
      if (!row || row.v !== CATALOG_VERSION || row.script !== runtime.script || !Array.isArray(row.models)) return;
      this.shared.models = row.models.filter(validModel);
      const needsLabels = this.profile.id === "codebuddy-cli" && row.creditLabels !== true;
      this.shared.fetched = !needsLabels && typeof row.fetched === "number" ? row.fetched : 0;
      if (this.shared.models.length > 0) {
        this.shared.announced = true;
        this.shared.discoveryError = void 0;
        this.shared.announcedFailure = false;
      }
    } catch (error) {
      this.log(`loadCache failed: ${String(error?.message ?? error)}`);
    }
  }
  /**
   * Discover models from the CLI, once per process. Returns whether the published list
   * changed. A fresh cache skips discovery unless `force` is set. Listeners (every
   * activation) are notified when a first catalog arrives or the list changed.
   */
  async refreshModels(force = false) {
    const runtime = this.options.runtime;
    if (!runtime) return false;
    const shared = this.shared;
    if (!force && shared.models.length > 0 && Date.now() - shared.fetched < CATALOG_TTL_MS) return false;
    if (shared.inflight) return shared.inflight;
    const started = (async () => {
      let found;
      try {
        found = await discoverModels(runtime, this.options.directory, this.profile);
      } catch (error) {
        const message = String(error?.message ?? error);
        shared.discoveryError = message;
        this.log(`model discovery failed: ${message}`);
        if (shared.models.length === 0 && !shared.announcedFailure) {
          shared.announcedFailure = true;
          this.announce();
        }
        return false;
      }
      if (found.models.length === 0) {
        shared.discoveryError = `${this.profile.toolLabel} \u672A\u8FD4\u56DE\u4EFB\u4F55\u6A21\u578B`;
        this.log("model discovery returned no models");
        if (shared.models.length === 0 && !shared.announcedFailure) {
          shared.announcedFailure = true;
          this.announce();
        }
        return false;
      }
      shared.discoveryError = void 0;
      shared.announcedFailure = false;
      const changed = JSON.stringify(found.models) !== JSON.stringify(shared.models);
      shared.models = found.models;
      shared.fetched = Date.now();
      const shouldAnnounce = changed || !shared.announced;
      shared.announced = true;
      const row = {
        v: CATALOG_VERSION,
        ...this.profile.id === "codebuddy-cli" ? { creditLabels: true } : {},
        fetched: shared.fetched,
        script: runtime.script,
        ...found.agent?.version === void 0 ? {} : { version: found.agent.version },
        models: shared.models
      };
      try {
        await this.options.storage.set(this.profile.catalogKey, row);
      } catch (error) {
        this.log(`catalog cache write failed: ${String(error?.message ?? error)}`);
      }
      this.log(`models refreshed: ${shared.models.length} model(s)`);
      if (shouldAnnounce) this.announce();
      return changed;
    })();
    shared.inflight = started.finally(() => {
      shared.inflight = void 0;
    });
    return shared.inflight;
  }
  hasSession(sessionID) {
    return this.sessions.has(sessionID);
  }
  /** Ask the CLI to cancel the session's active turn, if it has one. */
  cancel(sessionID, reason = "cancelled by host") {
    const state = this.sessions.get(sessionID);
    if (!state?.acp || !state.acpSessionId) return;
    if (state.activeTurn) {
      state.activeTurn.cancel(reason);
      return;
    }
    this.log(`cancelling session ${sessionID}: ${reason}`);
    state.acp.cancel(state.acpSessionId);
  }
  /** The OpenCode session moved to another directory: drop the old-cwd child process. */
  async handleMoved(sessionID) {
    const state = this.sessions.get(sessionID);
    if (!state) return;
    this.log(`session moved: ${sessionID}`);
    await this.disposeStateAcp(state);
    state.cwd = void 0;
  }
  stateFor(sessionID) {
    let state = this.sessions.get(sessionID);
    if (!state) {
      state = { chain: Promise.resolve(), results: /* @__PURE__ */ new Map(), resultOrder: [] };
      this.sessions.set(sessionID, state);
    }
    return state;
  }
  /** Run one turn, serialized on the OpenCode session, deduplicated by message id. */
  async runTurn(input) {
    const state = this.stateFor(input.sessionID);
    const task = state.chain.then(() => this.doTurn(state, input));
    state.chain = task.then(
      () => void 0,
      () => void 0
    );
    return task;
  }
  async doTurn(state, input) {
    const key = input.messageKey;
    if (key !== void 0 && state.results.has(key)) {
      const cached = state.results.get(key);
      this.log(`duplicate request for message ${key} suppressed; replaying cached result`);
      replayResult(cached, input.emit);
      return cached;
    }
    if (!this.options.runtime) {
      throw new Error(this.options.runtimeError ?? `${this.profile.toolLabel} \u4E0D\u53EF\u7528`);
    }
    const cwd = await this.options.directoryOf(input.sessionID);
    if (state.cwd !== void 0 && state.cwd !== cwd) {
      this.log(`session directory changed: ${state.cwd} -> ${cwd}`);
      await this.disposeStateAcp(state);
    }
    state.cwd = cwd;
    await this.ensureAcp(input.sessionID, state, cwd);
    const result = await this.executeTurn(state, input);
    if (key !== void 0 && result.stopReason !== "cancelled") {
      state.results.set(key, result);
      state.resultOrder.push(key);
      while (state.resultOrder.length > MAX_CACHED_RESULTS) {
        const oldest = state.resultOrder.shift();
        if (oldest !== void 0) state.results.delete(oldest);
      }
    }
    return result;
  }
  applyConfig(state, configOptions) {
    const model = configValue(configOptions, this.profile.modelConfigId);
    if (model !== void 0) state.model = model;
    const effort = configValue(configOptions, this.profile.effortConfigId);
    if (effort !== void 0) state.effort = effort;
  }
  onUpdate(state, acpSessionId, update) {
    if (state.acpSessionId !== acpSessionId) return;
    if (update.sessionUpdate === "config_option_update") {
      const configOptions = Array.isArray(update.configOptions) ? update.configOptions : [];
      this.applyConfig(state, configOptions);
    }
    state.turnSink?.(update);
  }
  async readStoredSession(sessionID) {
    try {
      const row = await this.options.storage.get(this.sessionKey(sessionID));
      if (!row || row.v !== 1 || typeof row.acpSessionId !== "string" || typeof row.cwd !== "string") return void 0;
      return row;
    } catch {
      return void 0;
    }
  }
  sessionKey(sessionID) {
    return `${this.profile.sessionKeyPrefix}${sessionID}`;
  }
  async writeStoredSession(sessionID, acpSessionId, cwd) {
    const row = { v: 1, acpSessionId, cwd, updated: Date.now() };
    try {
      await this.options.storage.set(this.sessionKey(sessionID), row);
    } catch (error) {
      this.log(`session mapping write failed: ${String(error?.message ?? error)}`);
    }
  }
  async removeStoredSession(sessionID) {
    try {
      await this.options.storage.remove(this.sessionKey(sessionID));
    } catch {
    }
  }
  async ensureAcp(sessionID, state, cwd) {
    if (!state.acp) {
      const acp = new AcpClient({
        runtime: this.options.runtime,
        cwd,
        profile: this.profile,
        permissionMode: this.permissionMode,
        onUpdate: (acpSessionId, update) => this.onUpdate(state, acpSessionId, update),
        onPermissionRequest: (_acpSessionId, params) => this.handlePermission(state, params),
        onExit: (reason) => {
          this.log(`acp exited: ${reason}`);
          if (state.acp === acp) {
            state.acp = void 0;
            state.acpSessionId = void 0;
            state.model = void 0;
            state.effort = void 0;
          }
        }
      });
      await acp.start();
      state.acp = acp;
    }
    if (!state.acpSessionId) {
      const stored = await this.readStoredSession(sessionID);
      let resumed = false;
      if (stored && stored.cwd === cwd) {
        try {
          const loaded = await state.acp.loadSession(stored.acpSessionId, cwd);
          state.acpSessionId = loaded.sessionId;
          resumed = true;
          this.log(`acp session resumed: ${loaded.sessionId} (${cwd})`);
        } catch (error) {
          this.log(`session/load failed, starting a new CLI session: ${String(error?.message ?? error)}`);
        }
      }
      if (!resumed) {
        const session = await state.acp.newSession(cwd);
        state.acpSessionId = session.sessionId;
        await this.writeStoredSession(sessionID, session.sessionId, cwd);
        this.log(`acp session opened: ${session.sessionId} (${cwd})`);
      }
      state.model = void 0;
      state.effort = void 0;
      state.freshSession = !resumed;
    }
  }
  async executeTurn(state, input) {
    const acp = state.acp;
    const acpSessionId = state.acpSessionId;
    const profile = this.profile;
    const tools = new ToolEventTracker(input.emit, {
      prefix: profile.toolPrefix,
      announceInProgress: profile.announceInProgress,
      toolName: (update) => profile.toolName(update)
    });
    const result = { text: "", reasoning: "", stopReason: "unknown", toolEvents: 0, toolTrace: tools.trace };
    const turnAbort = new AbortController();
    let cancelTimer;
    const cancelTurn = (reason) => {
      if (turnAbort.signal.aborted) return;
      turnAbort.abort();
      this.log(`turn aborted (${reason}); sending session/cancel`);
      acp.cancel(acpSessionId);
      cancelTimer = setTimeout(() => {
        this.log(`turn did not settle within ${CANCEL_GRACE_MS}ms after cancel; killing the CLI process tree`);
        if (state.acp === acp) {
          state.acp = void 0;
          state.acpSessionId = void 0;
          state.model = void 0;
          state.effort = void 0;
        }
        void acp.dispose();
      }, CANCEL_GRACE_MS);
      cancelTimer.unref?.();
    };
    const onHostAbort = () => cancelTurn("host aborted the request");
    if (input.signal.aborted) turnAbort.abort();
    else input.signal.addEventListener("abort", onHostAbort, { once: true });
    state.activeTurn = { sessionID: input.sessionID, signal: turnAbort.signal, cancel: cancelTurn };
    try {
      if (!turnAbort.signal.aborted) {
        if (state.model !== input.model) {
          state.model = void 0;
          if (profile.modelSwitchByConfig) {
            const reported = await acp.setConfigOption(acpSessionId, profile.modelConfigId, input.model);
            this.applyConfig(state, reported);
            const current = configValue(reported, profile.modelConfigId) ?? state.model;
            if (current !== void 0 && current !== input.model) {
              throw new Error(`\u6A21\u578B\u5207\u6362\u672A\u751F\u6548\uFF1A\u8BF7\u6C42 ${input.model}\uFF0C${profile.toolLabel} \u62A5\u544A ${current}`);
            }
          } else {
            await acp.setModel(acpSessionId, input.model);
            if (state.model !== void 0 && state.model !== input.model) {
              throw new Error(`\u6A21\u578B\u5207\u6362\u672A\u751F\u6548\uFF1A\u8BF7\u6C42 ${input.model}\uFF0C${profile.toolLabel} \u62A5\u544A ${state.model}`);
            }
          }
          if (state.model === void 0) state.model = input.model;
          this.log(`model set: ${state.model}`);
        }
        if (!turnAbort.signal.aborted && input.effort !== void 0 && input.effort.length > 0 && state.effort !== input.effort) {
          state.effort = void 0;
          const reported = await acp.setConfigOption(acpSessionId, profile.effortConfigId, input.effort);
          this.applyConfig(state, reported);
          const current = configValue(reported, profile.effortConfigId) ?? state.effort;
          if (current !== void 0 && current !== input.effort) {
            throw new Error(`\u63A8\u7406\u5F3A\u5EA6\u672A\u751F\u6548\uFF1A\u8BF7\u6C42 ${input.effort}\uFF0C${profile.toolLabel} \u62A5\u544A ${current}`);
          }
          state.effort = input.effort;
          this.log(`effort set: ${input.effort}`);
        }
      }
      if (turnAbort.signal.aborted) {
        result.stopReason = "cancelled";
      } else {
        state.turnSink = (update) => {
          const kind = update.sessionUpdate;
          if (kind === "agent_message_chunk") {
            const text = contentText(update.content);
            if (text) {
              result.text += text;
              input.emit({ type: "text", text });
            }
          } else if (kind === "agent_thought_chunk") {
            const text = contentText(update.content);
            if (text) {
              result.reasoning += text;
              input.emit({ type: "reasoning", text });
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            tools.apply(update);
          }
        };
        const promptText = state.freshSession === true && input.historySeed !== void 0 && input.historySeed.length > 0 ? `${input.historySeed}

\u5F53\u524D\u7528\u6237\u6D88\u606F\uFF1A
${input.text}` : input.text;
        state.freshSession = false;
        try {
          const response = await acp.prompt(acpSessionId, promptText);
          result.stopReason = String(response?.stopReason ?? "unknown");
        } catch (error) {
          if (!turnAbort.signal.aborted) throw error;
          result.stopReason = "cancelled";
        }
      }
    } finally {
      if (cancelTimer !== void 0) clearTimeout(cancelTimer);
      input.signal.removeEventListener("abort", onHostAbort);
      tools.settleRemaining(turnAbort.signal.aborted ? "\u5DF2\u505C\u6B62\uFF0C\u5DE5\u5177\u8C03\u7528\u672A\u8FD4\u56DE\u7ED3\u679C" : "\u5DE5\u5177\u8C03\u7528\u672A\u8FD4\u56DE\u7ED3\u679C\u5373\u7ED3\u675F");
      state.turnSink = void 0;
      if (state.activeTurn?.cancel === cancelTurn) state.activeTurn = void 0;
      if (profile.id === CODEBUDDY_PROVIDER_ID && state.acp === acp && (turnAbort.signal.aborted || result.stopReason === "cancelled")) {
        await this.disposeStateAcp(state);
      }
    }
    result.toolEvents = tools.callCount;
    this.log(
      `turn finished: stopReason=${result.stopReason} text=${result.text.length} reasoning=${result.reasoning.length} toolEvents=${result.toolEvents}`
    );
    input.emit({ type: "finish", reason: finishReason(result.stopReason), raw: result.stopReason });
    return result;
  }
  /**
   * Relay one `session/request_permission` to the host. Fails closed: a request from
   * another session, outside a turn, or without a host approval bridge is declined;
   * a cancelled turn leaves the ask unanswered so `session/cancel` settles the CLI.
   */
  async handlePermission(state, params) {
    const turn = state.activeTurn;
    if (!turn || state.acpSessionId === void 0 || params.sessionId !== state.acpSessionId) {
      this.log("permission request declined: no active turn or ACP session mismatch");
      return selectPermissionOption(params.options, "denied");
    }
    if (turn.signal.aborted) return void 0;
    const assert = this.options.assertPermission;
    if (!assert) {
      this.log("permission request declined: no host approval bridge");
      return selectPermissionOption(params.options, "denied");
    }
    const input = permissionAssertInput(params, turn.sessionID, this.profile.permissionAction, (call) => this.profile.toolName(call));
    this.log(
      `permission asked: action=${input.action} tool=${String(input.metadata?.tool ?? "?")} kind=${String(input.metadata?.kind ?? "-")}`
    );
    let decision;
    try {
      decision = await assert(input, turn.signal);
    } catch (error) {
      this.log(`permission assertion failed: ${String(error?.message ?? error)}`);
      decision = "denied";
    }
    if (turn.signal.aborted || decision === "interrupted") {
      this.log("permission request left unanswered: turn cancelled");
      return void 0;
    }
    const reply = selectPermissionOption(params.options, decision === "allowed" ? "allowed" : "denied");
    this.log(`permission answered: ${decision} -> ${reply === "cancelled" ? "cancelled" : reply.optionId}`);
    return reply;
  }
  async disposeStateAcp(state) {
    const acp = state.acp;
    state.acp = void 0;
    state.acpSessionId = void 0;
    state.model = void 0;
    state.effort = void 0;
    state.turnSink = void 0;
    state.activeTurn = void 0;
    state.freshSession = void 0;
    if (acp) await acp.dispose();
  }
  /**
   * Stop one OpenCode session: kill its CLI process tree and forget its in-memory state.
   * `forget` also drops the persisted OpenCode↔ACP session mapping; plugin teardown
   * keeps it so the next activation can `session/load` the same CLI conversation.
   */
  async stopSession(sessionID, reason = "session closed", forget = true) {
    const state = this.sessions.get(sessionID);
    if (!state) {
      if (forget) await this.removeStoredSession(sessionID);
      return;
    }
    this.sessions.delete(sessionID);
    this.log(`stopping session ${sessionID}: ${reason}`);
    const closing = this.disposeStateAcp(state);
    await Promise.allSettled([state.chain, closing]);
    if (forget) await this.removeStoredSession(sessionID);
  }
  /** Plugin teardown: stop every child process this activation started, keeping session mappings. */
  async disposeAll() {
    const ids2 = [...this.sessions.keys()];
    await Promise.allSettled(ids2.map((sessionID) => this.stopSession(sessionID, "plugin disposed", false)));
  }
};
function contentText(content) {
  if (!content) return "";
  if (Array.isArray(content)) return content.map(contentText).join("");
  if (typeof content === "string") return content;
  if (typeof content !== "object") return "";
  const block = content;
  if (block.type === "text" && typeof block.text === "string") return block.text;
  return "";
}
function toolNameFor(kind, prefix = "doubao_") {
  const raw = typeof kind === "string" ? kind.trim().toLowerCase() : "";
  const clean = raw.replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return `${prefix}${clean.length > 0 ? clean : "tool"}`;
}
function toolCallInput(update) {
  const input = {};
  if (typeof update.title === "string" && update.title.length > 0) input.title = update.title;
  if (typeof update.kind === "string" && update.kind.length > 0) input.kind = update.kind;
  if (Array.isArray(update.locations) && update.locations.length > 0) input.locations = update.locations;
  if (update.rawInput !== void 0) input.rawInput = update.rawInput;
  return input;
}
function toolResultText(update) {
  const parts = [];
  const content = update.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const block = item;
      if (block.type === "content") {
        const text = contentText(block.content);
        if (text.length > 0) parts.push(text);
      } else if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "diff" && typeof block.path === "string") {
        parts.push(block.path);
      }
    }
  } else if (typeof content === "string") {
    parts.push(content);
  }
  const joined = parts.join("").trim();
  if (joined.length > 0) return joined;
  const rawOutput = update.rawOutput;
  if (typeof rawOutput === "string") return rawOutput.trim();
  if (rawOutput && typeof rawOutput === "object") {
    const record = rawOutput;
    if (typeof record.text === "string" && record.text.trim().length > 0) return record.text.trim();
    try {
      const json = JSON.stringify(rawOutput);
      if (typeof json === "string") return json;
    } catch {
    }
    return String(rawOutput);
  }
  return "";
}
var ToolEventTracker = class {
  trace = [];
  callCount = 0;
  calls = /* @__PURE__ */ new Map();
  emit;
  prefix;
  announceInProgress;
  toolName;
  constructor(emit, options = {}) {
    this.emit = emit;
    this.prefix = options.prefix ?? "doubao_";
    this.announceInProgress = options.announceInProgress ?? true;
    this.toolName = options.toolName;
  }
  announce(call) {
    const kind = call.merged.kind;
    const source = call.metaTool ?? (typeof kind === "string" && kind.length > 0 ? kind : void 0);
    const tool = toolNameFor(source, this.prefix);
    const input = toolCallInput(call.merged);
    call.announced = true;
    call.tool = tool;
    this.callCount += 1;
    this.trace.push({ kind: "call", id: call.id, tool, input });
    this.emit({ type: "tool-call", id: call.id, tool, input });
  }
  apply(update) {
    const id = typeof update.toolCallId === "string" && update.toolCallId.length > 0 ? update.toolCallId : void 0;
    if (id === void 0) return;
    let call = this.calls.get(id);
    if (!call) {
      call = { id, merged: {}, tool: "", announced: false, settled: false };
      this.calls.set(id, call);
    }
    if (!call.announced) call.merged = { ...call.merged, ...update };
    if (call.metaTool === void 0 && this.toolName) {
      const fromUpdate = this.toolName(update);
      if (fromUpdate !== void 0) call.metaTool = fromUpdate;
    }
    const status = typeof update.status === "string" ? update.status : "";
    if (!call.announced) {
      const ready = this.announceInProgress || status === "pending" || TERMINAL_TOOL_STATUS.has(status);
      if (ready) this.announce(call);
    }
    if (!call.announced || call.settled) return;
    if (!TERMINAL_TOOL_STATUS.has(status)) return;
    call.settled = true;
    const text = toolResultText(update);
    const isError = status === "failed";
    this.trace.push({ kind: "result", id: call.id, tool: call.tool, text, isError });
    this.emit({ type: "tool-result", id: call.id, tool: call.tool, text, isError });
  }
  settleRemaining(message) {
    for (const call of this.calls.values()) {
      if (call.settled) continue;
      call.settled = true;
      if (!call.announced) continue;
      this.trace.push({ kind: "result", id: call.id, tool: call.tool, text: message, isError: true });
      this.emit({ type: "tool-result", id: call.id, tool: call.tool, text: message, isError: true });
    }
  }
};
function optionIdOf(option) {
  return typeof option.optionId === "string" && option.optionId.length > 0 ? option.optionId : void 0;
}
function selectPermissionOption(options, decision) {
  const list = Array.isArray(options) ? options : [];
  if (decision === "allowed") {
    const allow = list.find((option) => option.kind === "allow_once" && optionIdOf(option) !== void 0);
    const allowId = allow ? optionIdOf(allow) : void 0;
    return allowId ? { optionId: allowId } : "cancelled";
  }
  const rejects = list.filter((option) => {
    if (optionIdOf(option) === void 0) return false;
    if (option.kind === "reject_once" || option.kind === "reject_always") return true;
    return /reject|deny/i.test(String(option.optionId ?? ""));
  });
  const pick = rejects.find((option) => option.optionId === "reject") ?? rejects.find((option) => option.optionId !== "reject_and_stop") ?? rejects[0];
  const pickId = pick ? optionIdOf(pick) : void 0;
  return pickId ? { optionId: pickId } : "cancelled";
}
function boundedJson(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== "string") return String(value);
    return text.length > METADATA_INPUT_LIMIT ? `${text.slice(0, METADATA_INPUT_LIMIT)}\u2026` : text;
  } catch {
    return String(value);
  }
}
function permissionAssertInput(params, sessionID, action = PERMISSION_ACTION, toolName) {
  const call = params.toolCall ?? {};
  const locations = Array.isArray(call.locations) ? call.locations.map((entry) => entry && typeof entry.path === "string" ? entry.path.trim() : "").filter((path) => path.length > 0) : [];
  const resources = [...locations];
  const rawInput = call.rawInput;
  if (resources.length === 0 && rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const record = rawInput;
    for (const field of RESOURCE_FIELDS) {
      const value = record[field];
      if (typeof value === "string" && value.trim().length > 0) {
        resources.push(value.trim());
        break;
      }
    }
  }
  const title = typeof call.title === "string" && call.title.trim().length > 0 ? call.title.trim() : void 0;
  const toolCallId = typeof call.toolCallId === "string" && call.toolCallId.length > 0 ? call.toolCallId : void 0;
  if (resources.length === 0) resources.push(title ?? toolCallId ?? "unknown");
  const kind = typeof call.kind === "string" && call.kind.length > 0 ? call.kind : void 0;
  const metaTool = toolName ? toolName(call) : void 0;
  const metadata = {
    provider: "openchamber-cli-bridge",
    tool: title ?? metaTool ?? kind ?? "unknown",
    ...kind === void 0 ? {} : { kind },
    ...metaTool === void 0 ? {} : { toolName: metaTool },
    ...toolCallId === void 0 ? {} : { toolCallId },
    ...locations.length > 0 ? { locations } : {},
    ...rawInput === void 0 ? {} : { input: boundedJson(rawInput) }
  };
  return { sessionID, action, resources, metadata };
}
function replayResult(result, emit) {
  if (result.reasoning) emit({ type: "reasoning", text: result.reasoning });
  if (result.text) emit({ type: "text", text: result.text });
  for (const entry of result.toolTrace ?? []) {
    if (entry.kind === "call") emit({ type: "tool-call", id: entry.id, tool: entry.tool, input: entry.input });
    else emit({ type: "tool-result", id: entry.id, tool: entry.tool, text: entry.text ?? "", isError: entry.isError === true });
  }
  emit({ type: "finish", reason: finishReason(result.stopReason), raw: result.stopReason });
}

// src/language-model.ts
var live = /* @__PURE__ */ new Map();
function registerBridge(generation, bridge) {
  live.set(generation, bridge);
}
function retireBridge(generation) {
  live.delete(generation);
}
function noGenerationMessage(toolLabel) {
  return `openchamber-cli-bridge: \u5F53\u524D\u8BF7\u6C42\u6CA1\u6709\u5BF9\u5E94\u7684\u5B58\u6D3B\u63D2\u4EF6\u5B9E\u4F8B\uFF08\u63D2\u4EF6\u53EF\u80FD\u521A\u88AB\u91CD\u8F7D\uFF09\u3002\u8BF7\u91CD\u8BD5\uFF0C\u6216\u91CD\u8F7D\u8BE5\u4F4D\u7F6E/\u91CD\u542F OpenCode \u670D\u52A1\u3002\u672A\u5411 ${toolLabel} \u53D1\u9001\u4EFB\u4F55\u5185\u5BB9\u3002`;
}
var CliLanguageModel = class {
  specificationVersion = "v3";
  provider;
  supportedUrls = {};
  modelId;
  profile;
  constructor(profile, modelId) {
    this.profile = profile;
    this.provider = profile.id;
    this.modelId = modelId;
  }
  async doGenerate(_options) {
    throw new Error(`openchamber-cli-bridge: ${this.profile.toolLabel} \u63D0\u4F9B\u5546\u53EA\u652F\u6301\u6D41\u5F0F\u8BF7\u6C42\uFF0C\u4E0D\u652F\u6301\u975E\u6D41\u5F0F\u751F\u6210\u3002`);
  }
  async doStream(options) {
    if (this.modelId === this.profile.missingModel.id) {
      return { stream: placeholderAnswer(this.profile.missingModel.text) };
    }
    if (this.modelId === this.profile.unavailableModel.id) {
      return { stream: placeholderAnswer(this.profile.unavailableModel.text()) };
    }
    const abort = new AbortController();
    const signal = options.abortSignal ? AbortSignal.any([abort.signal, options.abortSignal]) : abort.signal;
    const headers = options.headers ?? {};
    const sessionID = headers[SESSION_HEADER];
    if (!sessionID) {
      return { stream: refused("openchamber-cli-bridge: \u8BF7\u6C42\u7F3A\u5C11 OpenCode \u4F1A\u8BDD ID\uFF0C\u5DF2\u62D2\u7EDD\u3002") };
    }
    const kind = parseKind(headers[KIND_HEADER]);
    if (kind !== "primary") {
      return {
        stream: refused(
          `openchamber-cli-bridge: \u5F53\u524D\u7248\u672C\u53EA\u5904\u7406\u4E3B\u5BF9\u8BDD\u8BF7\u6C42\uFF0C\u4E0D\u5904\u7406 ${kind ?? "\u672A\u77E5"} \u8BF7\u6C42\uFF08\u4F8B\u5982\u81EA\u52A8\u6807\u9898\u3001\u538B\u7F29\u6216\u8F85\u52A9\u751F\u6210\uFF09\u3002`
        )
      };
    }
    const generation = headers[ROUTE_HEADER];
    const bridge = generation ? live.get(generation) : void 0;
    if (!bridge) return { stream: refused(noGenerationMessage(this.profile.toolLabel)) };
    const text = lastUserText(options.prompt);
    if (!text) {
      return { stream: refused(`openchamber-cli-bridge: \u8BF7\u6C42\u4E2D\u6CA1\u6709\u53EF\u53D1\u9001\u7ED9 ${this.profile.toolLabel} \u7684\u7528\u6237\u6587\u672C\u3002`) };
    }
    const settings = providerSettings(options.providerOptions?.[this.provider]);
    const historySeed = conversationSeed(options.prompt);
    return {
      stream: this.stream({
        bridge,
        sessionID,
        text,
        model: this.modelId,
        ...settings.effort === void 0 ? {} : { effort: settings.effort },
        ...settings.messageKey === void 0 ? {} : { messageKey: settings.messageKey },
        ...historySeed === void 0 ? {} : { historySeed },
        signal,
        abort
      })
    };
  }
  stream(input) {
    const state = { cancelled: false, closed: false, task: Promise.resolve() };
    return new ReadableStream({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings: [] });
        const convert = make();
        const close = () => {
          if (state.closed) return;
          state.closed = true;
          try {
            controller.close();
          } catch {
          }
        };
        const emit = (event) => {
          if (state.cancelled || state.closed) return;
          for (const part of convert(event)) controller.enqueue(part);
        };
        state.task = input.bridge.runTurn({
          sessionID: input.sessionID,
          ...input.messageKey === void 0 ? {} : { messageKey: input.messageKey },
          model: input.model,
          ...input.effort === void 0 ? {} : { effort: input.effort },
          ...input.historySeed === void 0 ? {} : { historySeed: input.historySeed },
          text: input.text,
          signal: input.signal,
          emit
        }).then(
          () => {
            if (!state.cancelled) close();
          },
          (error) => {
            if (state.cancelled || state.closed) return;
            controller.enqueue({ type: "error", error });
            close();
          }
        );
      },
      cancel: () => {
        state.cancelled = true;
        input.abort.abort();
        return state.task.then(() => void 0);
      }
    });
  }
};
function lastUserText(prompt) {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index];
    if (!message || message.role !== "user") continue;
    const text = messageText(message);
    if (text.length > 0) return text;
  }
  return "";
}
function messageText(message) {
  if (typeof message.content === "string") return message.content.trim();
  const parts = [];
  for (const part of message.content) {
    if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
  }
  return parts.join("\n").trim();
}
function conversationSeed(prompt, limit = 12e3) {
  let lastUserIndex = -1;
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    if (prompt[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  if (lastUserIndex <= 0) return void 0;
  const lines = [];
  for (let index = 0; index < lastUserIndex; index += 1) {
    const message = prompt[index];
    if (!message) continue;
    const text = messageText(message);
    if (!text) continue;
    if (message.role === "user") lines.push(`[\u7528\u6237] ${text}`);
    else if (message.role === "assistant") lines.push(`[\u52A9\u624B] ${text}`);
  }
  if (lines.length === 0) return void 0;
  let transcript = lines.join("\n");
  if (transcript.length > limit) transcript = transcript.slice(transcript.length - limit);
  return `\u4EE5\u4E0B\u662F\u672C\u4F1A\u8BDD\u6B64\u524D\u7684\u5BF9\u8BDD\u8BB0\u5F55\uFF08\u6765\u81EA\u5176\u4ED6\u6A21\u578B\uFF0C\u4EC5\u4F9B\u4E86\u89E3\u4E0A\u4E0B\u6587\uFF0C\u4E0D\u8981\u9010\u6761\u590D\u8FF0\uFF09\uFF1A
${transcript}
---`;
}
function providerSettings(value) {
  if (!value || typeof value !== "object") return {};
  const record = value;
  const effort = typeof record.effort === "string" && record.effort.length > 0 ? record.effort : void 0;
  const messages = Array.isArray(record[MESSAGES_OPTION]) ? record[MESSAGES_OPTION].filter((id) => typeof id === "string" && id.length > 0) : [];
  const messageKey = messages.length > 0 ? messages[messages.length - 1] : void 0;
  return {
    ...effort === void 0 ? {} : { effort },
    ...messageKey === void 0 ? {} : { messageKey }
  };
}
function refused(message) {
  return new ReadableStream({
    start: (controller) => {
      controller.enqueue({ type: "error", error: new Error(message) });
      controller.enqueue({ type: "finish", finishReason: { unified: "error", raw: "refused" }, usage: EMPTY_USAGE });
      controller.close();
    }
  });
}
function placeholderAnswer(text) {
  return new ReadableStream({
    start: (controller) => {
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "placeholder" });
      controller.enqueue({ type: "text-delta", id: "placeholder", delta: text });
      controller.enqueue({ type: "text-end", id: "placeholder" });
      controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: EMPTY_USAGE });
      controller.close();
    }
  });
}

// src/management.ts
import { mkdirSync, readFileSync as readFileSync2, realpathSync, renameSync, statSync as statSync2, writeFileSync } from "node:fs";
import { dirname as dirname2, isAbsolute, join as join2, relative, resolve } from "node:path";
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
    const root = dirname2(dirname2(path));
    const [pkg, entry] = id === ids[0] ? ["@bytedance/doubao-cli", "scripts/run.cjs"] : ["@tencent-ai/codebuddy-code", "bin/codebuddy"];
    return relative(root, path).replaceAll("\\", "/") === entry && statSync2(path).isFile() && JSON.parse(readFileSync2(join2(root, "package.json"), "utf8")).name === pkg;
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
    return JSON.parse(readFileSync2(join2(dir, key + ".json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw Error("\u672C\u5730\u72B6\u6001\u65E0\u6CD5\u8BFB\u53D6");
  }
}
function saveState(key, value, dir = stateDir) {
  mkdirSync(dir, { recursive: true });
  const tmp = join2(dir, `${key}.${randomUUID()}.tmp`);
  writeFileSync(tmp, JSON.stringify(value), { mode: 384, flag: "wx" });
  renameSync(tmp, join2(dir, key + ".json"));
}
function loadSettings(dir = stateDir) {
  return settingsFrom(readState("settings", defaults(), dir), false);
}
function pending(id, dir = stateDir) {
  const task = readState(id + "-request", null, dir);
  if (!task || !task.request || !(Math.abs(Date.now() - task.at) < 6e4)) return;
  if (readState(id + "-reply", null, dir)?.request !== task.request) return task;
}

// src/panel-link.ts
import { unwatchFile, watchFile } from "node:fs";
import { join as join3 } from "node:path";
function linkPanel(id, options, script, bridge, warn, dir = stateDir) {
  let closed = false;
  let busy = false;
  function publish() {
    if (closed) return;
    try {
      saveState(id, { ...bridge.catalogStatus, script, options, observed: Date.now() }, dir);
    } catch {
      warn("\u9762\u677F\u72B6\u6001\u5199\u5165\u5931\u8D25");
    }
  }
  const file = join3(dir, id + "-request.json");
  async function check() {
    if (closed || busy) return;
    busy = true;
    try {
      const task = pending(id, dir);
      if (!task) return;
      await bridge.refreshModels(true);
      if (closed) return;
      publish();
      if (pending(id, dir)?.request === task.request) {
        saveState(id + "-reply", { ...task, error: bridge.catalogStatus.error }, dir);
      }
    } catch {
      warn("\u9762\u677F\u5237\u65B0\u8BF7\u6C42\u5904\u7406\u5931\u8D25");
    } finally {
      busy = false;
    }
  }
  publish();
  try {
    watchFile(file, { persistent: false, interval: 1200 }, check);
  } catch {
    warn("\u65E0\u6CD5\u76D1\u542C\u9762\u677F\u5237\u65B0\u8BF7\u6C42");
  }
  void check();
  return { publish, close() {
    closed = true;
    unwatchFile(file, check);
  } };
}

// src/index.ts
function buildProviderEntries(models, generation, profile = DOUBAO_PROFILE) {
  const providerID = Provider.ID.make(profile.id);
  const info = {
    ...Provider.Info.empty(providerID),
    name: profile.name,
    activation: "enabled",
    package: PROVIDER_PACKAGE
  };
  const entries = models.map((model) => {
    const defaults2 = Model.Info.default(providerID, Model.ID.make(model.id));
    const defaultEffort = model.defaultEffort;
    return {
      ...defaults2,
      name: model.name,
      package: PROVIDER_PACKAGE,
      // Inert marker: OpenCode caches LanguageModel objects by model settings and never
      // evicts them on plugin reload, so a fresh generation forces a cache miss. The
      // effort here is what OpenCode's `Default` variant sends (the CLI's own default).
      settings: {
        bridgeGeneration: generation,
        ...defaultEffort === void 0 ? {} : { effort: defaultEffort }
      },
      capabilities: {
        ...defaults2.capabilities,
        tools: true,
        input: ["text"],
        output: ["text"]
      },
      variants: model.efforts.map((level) => ({
        id: Model.VariantID.make(level),
        settings: { effort: level }
      }))
    };
  });
  return { info, models: entries };
}
var REFRESH_COMMAND = {
  name: DOUBAO_PROFILE.refreshCommand,
  description: "\u91CD\u65B0\u4ECE\u8C46\u5305 CLI \u83B7\u53D6\u53EF\u7528\u6A21\u578B\u4E0E\u63A8\u7406\u5F3A\u5EA6\u6863\u4F4D"
};
function unwrapTitlePrompt(text) {
  const message = /<message>([\s\S]*?)<\/message>/i.exec(text);
  if (message?.[1]) return message[1].trim();
  const conversation = /<conversation>\s*(?:Original request:\s*)?([\s\S]*?)(?:\r?\n\r?\nRecent conversation:|<\/conversation>)/i.exec(text);
  if (conversation?.[1]) return conversation[1].trim();
  return text;
}
function summarizeTitle(messages) {
  for (const message of messages) {
    if (message?.role !== "user" || !Array.isArray(message.content)) continue;
    const raw = message.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join(" ");
    const text = unwrapTitlePrompt(raw).replace(/\s+/g, " ").trim();
    if (!text) continue;
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  }
  return void 0;
}
function needsCodeBuddyCheck(event) {
  return event.action === CODEBUDDY_PERMISSION_ACTION && event.metadata?.provider === PACKAGE_NAME && event.effect === "allow";
}
function requireAsk(event, permissions) {
  if (event.effect === "allow" && permissions && typeof permissions === "object" && "mode" in permissions && permissions.mode === "ask") event.effect = "ask";
}
var index_default = Plugin.define({
  id: PLUGIN_ID,
  effect: (ctx) => Effect.gen(function* () {
    const generation = randomUUID2();
    const effectContext = yield* Effect.context();
    const log = (message) => {
      Effect.runForkWith(effectContext)(Effect.logInfo(`[cli-bridge] ${message}`));
    };
    const warn = (message) => {
      Effect.runForkWith(effectContext)(Effect.logWarning(`[cli-bridge] ${message}`));
    };
    const directoryOf = (sessionID) => Effect.runPromise(
      ctx.session.get({ sessionID }).pipe(
        Effect.map((session) => {
          const dir = session?.location?.directory;
          return typeof dir === "string" && dir.length > 0 ? dir : ctx.location.directory;
        })
      )
    ).catch(() => ctx.location.directory);
    yield* ctx.permission.hook("evaluate", (event) => {
      if (!needsCodeBuddyCheck(event)) return Effect.void;
      return ctx.session.get({ sessionID: event.sessionID }).pipe(
        Effect.map((info) => {
          requireAsk(event, info.metadata?.permissions);
          if (event.effect === "ask") log("[codebuddy-cli] session ask: allow -> ask");
        }),
        Effect.catch(() => Effect.sync(() => {
          event.effect = "deny";
          warn("[codebuddy-cli] session mode unavailable; denied");
        }))
      );
    });
    const assertPermission = async (input, signal) => {
      const fiber = Effect.runFork(
        ctx.permission.assert(input)
      );
      const interrupt = () => {
        Effect.runFork(Fiber.interrupt(fiber));
      };
      if (signal.aborted) interrupt();
      else signal.addEventListener("abort", interrupt, { once: true });
      try {
        const exit = await Effect.runPromise(Fiber.await(fiber));
        if (Exit.isSuccess(exit)) return "allowed";
        if (Cause.hasInterrupts(exit.cause)) return "interrupted";
        if (Cause.hasDies(exit.cause)) return "rejected";
        return "denied";
      } finally {
        signal.removeEventListener("abort", interrupt);
      }
    };
    const storage = {
      get: (key) => Effect.runPromise(ctx.storage.get(key)),
      set: (key, value) => Effect.runPromise(ctx.storage.set(key, value)),
      remove: (key) => Effect.runPromise(ctx.storage.remove(key))
    };
    const managers = [];
    let settings = defaults();
    try {
      settings = loadSettings();
    } catch {
      warn("\u7BA1\u7406\u8BBE\u7F6E\u4E0D\u53EF\u8BFB\uFF0C\u5DF2\u56DE\u9000\u9ED8\u8BA4\u914D\u7F6E");
    }
    for (const profile of PROVIDER_PROFILES) {
      const id = profile.id;
      const options = settings.providers[id];
      if (!options.enabled) continue;
      const key = id === "doubao-cli" ? "DOUBAO_CLI" : "CODEBUDDY_CLI";
      const resolved = !validScript(id, options.script) ? { error: "\u6307\u5B9A\u7684 CLI \u8DEF\u5F84\u5DF2\u5931\u6548" } : profile.resolveRuntime(options.script ? { ...process.env, [key]: options.script } : process.env);
      const runtime = "runtime" in resolved ? resolved.runtime : void 0;
      const runtimeError = "error" in resolved ? resolved.error : void 0;
      if (runtimeError !== void 0) log(`[${profile.id}] runtime unavailable: ${runtimeError}`);
      const bridge = new BridgeManager({
        profile,
        ...runtime === void 0 ? {} : { runtime },
        ...runtimeError === void 0 ? {} : { runtimeError },
        directory: ctx.location.directory,
        directoryOf,
        storage,
        assertPermission,
        log: (message) => log(`[${profile.id}] ${message}`)
      });
      const routeKey = `${profile.id}:${generation}`;
      registerBridge(routeKey, bridge);
      managers.push({ profile, bridge, routeKey, ...runtime === void 0 ? {} : { runtime } });
      yield* Effect.addFinalizer(
        () => Effect.promise(async () => {
          retireBridge(routeKey);
          await bridge.disposeAll();
        })
      );
      yield* Effect.promise(() => bridge.loadCache());
    }
    const publishStatus = /* @__PURE__ */ new Map();
    for (const { profile, bridge, routeKey, runtime } of managers) {
      const providerID = profile.id;
      const id = providerID;
      const panel = linkPanel(id, settings.providers[id], runtime?.script, bridge, warn);
      publishStatus.set(id, panel.publish);
      yield* Effect.addFinalizer(() => Effect.sync(panel.close));
      yield* ctx.provider.transform((editor) => {
        if (editor.get(providerID)) editor.remove(providerID);
        const entries = buildProviderEntries(bridge.models, generation, profile);
        editor.add({ info: entries.info, models: entries.models });
      });
      yield* ctx.aisdk.hook(
        "sdk",
        (event) => {
          if (event.package !== PACKAGE_NAME) return Effect.void;
          event.sdk = { languageModel: (modelID) => new CliLanguageModel(profile, modelID) };
          return Effect.void;
        },
        { providerID }
      );
      yield* ctx.aisdk.hook(
        "language",
        (event) => {
          const id2 = String(event.model?.modelID ?? event.model?.id ?? "");
          event.language = new CliLanguageModel(profile, id2);
          return Effect.void;
        },
        { providerID }
      );
      yield* ctx.session.hook(
        "model.request",
        (event) => Effect.sync(() => {
          event.headers[KIND_HEADER] = event.kind;
          event.headers[ROUTE_HEADER] = routeKey;
        }),
        { providerID }
      );
      yield* ctx.session.hook(
        "context",
        (event) => Effect.sync(() => {
          if (event.model.providerID !== providerID) return;
          const ids2 = event.messages.map((message) => message.id).filter((id2) => typeof id2 === "string" && id2.length > 0);
          event.options[MESSAGES_OPTION] = ids2;
          event.system = [];
          event.tools = {};
        }),
        { providerID }
      );
      yield* ctx.session.hook(
        "retry",
        (event) => Effect.sync(() => {
          event.decision = { retry: false };
        }),
        { providerID }
      );
      yield* ctx.session.hook(
        "title",
        (event) => Effect.sync(() => {
          if (event.result) return;
          const title = summarizeTitle(event.messages);
          if (title) event.result = title;
        }),
        { providerID }
      );
      const unsubscribe = bridge.onCatalogChanged(() => {
        Effect.runFork(ctx.provider.reload().pipe(Effect.catch(() => Effect.void)));
      });
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      yield* Effect.forkScoped(
        Effect.promise(async () => {
          try {
            await bridge.refreshModels(false);
            panel.publish();
          } catch (error) {
            warn(`[${profile.id}] model discovery failed: ${String(error?.message ?? error)}`);
          }
        })
      );
    }
    yield* ctx.command.transform((draft) => {
      for (const { profile, bridge } of managers) {
        draft.add({
          name: profile.refreshCommand,
          description: `\u91CD\u65B0\u4ECE ${profile.toolLabel} \u83B7\u53D6\u53EF\u7528\u6A21\u578B\u4E0E\u63A8\u7406\u5F3A\u5EA6\u6863\u4F4D`,
          execute: () => Effect.gen(function* () {
            const changed = yield* Effect.promise(() => bridge.refreshModels(true));
            publishStatus.get(profile.id)?.();
            yield* Effect.logInfo(`[cli-bridge] ${profile.id} models refreshed by command (changed=${changed})`);
          }).pipe(
            Effect.catch(
              (error) => Effect.logWarning(
                `[cli-bridge] ${profile.id} model refresh failed: ${String(error?.message ?? error)}`
              )
            )
          )
        });
      }
    }).pipe(Effect.asVoid);
    yield* Effect.forkScoped(
      ctx.event.subscribe({
        types: ["session.deleted", "session.moved", "session.execution.interrupted", "session.execution.failed"]
      }).pipe(
        Stream.runForEach((event) => {
          const sessionID = event?.data?.sessionID;
          if (typeof sessionID !== "string" || sessionID.length === 0) return Effect.void;
          if (event.type === "session.deleted") {
            return Effect.promise(async () => {
              await Promise.all(managers.map(({ bridge }) => bridge.stopSession(sessionID, "session deleted")));
            });
          }
          if (event.type === "session.moved") {
            return Effect.promise(async () => {
              await Promise.all(managers.map(({ bridge }) => bridge.handleMoved(sessionID)));
            });
          }
          return Effect.sync(() => {
            for (const { bridge } of managers) bridge.cancel(sessionID, event.type);
          });
        }),
        Effect.catch(() => Effect.void)
      )
    );
    yield* Effect.logInfo("OpenChamber CLI Bridge loaded", {
      directory: ctx.location.directory,
      providers: managers.map(({ profile, bridge, runtime }) => ({
        id: profile.id,
        script: runtime?.script,
        models: bridge.models.length
      })),
      generation
    });
  }).pipe(Effect.orDie)
});
export {
  REFRESH_COMMAND,
  buildProviderEntries,
  index_default as default,
  needsCodeBuddyCheck,
  requireAsk,
  summarizeTitle,
  unwrapTitlePrompt
};
