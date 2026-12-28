# OpenChamber CLI Bridge · v1.0.1（豆包 CLI 与 CodeBuddy CLI）

OpenCode V2 原生提供商插件。模型选择器分别显示「豆包 CLI」和「CodeBuddy CLI」。官方 CLI 执行工具并管理登录，插件不读取、不保存、不转发登录凭据。

## 1.0.1 本地候选版：积分标注

CodeBuddy CLI 模型名称按官方 `_meta.credits` 标注，例如 `Hy4.1 flash · 免费` 和 `Hy4.1 flash · 积分 ×0.03`。免费表示目录倍率为零，不代表不限量。缺失或无法解析时保留原名。豆包名称、模型 ID 和档位不变。重新加载插件后会后台更新旧目录，也可用 `/codebuddy-refresh-models` 主动刷新。刷新失败时仍可能看到缓存名称。

验证范围为 Windows。CodeBuddy 自然过期续期、无项目规则时的桌面弹窗尚未验证。OpenChamber 2.12.1 待审批时无法通过停止按钮或双 Esc 中断，详见下方「审批与停止」。

## 本地管理面板

提供商入口为 `build/index.js`。从源码开发时每次修改后执行 `npm run build`，再重新加载插件；安装包已经包含构建结果。

在 OpenChamber 扩展设置中添加本地扩展并允许本地服务，面板名为「CLI 管理」。OpenCode 仍通过原有 `plugins` 条目加载提供商。**两者必须使用同一份文件**：如果扩展安装程序复制了目录，应将 OpenCode 插件指向已安装的那份，或使用同源目录链接。避免同时注册两个提供商插件。首次使用需重新加载提供商插件。

- 「重新读取」只读最近一次报告；「刷新模型」要求正在运行的插件重新发现指定 CLI 的模型，最多等待 60 秒。目录数量不代表登录有效。刷新失败时可能保留上次成功的目录。
- 自定义路径需指向可信的官方 npm 包内 `scripts/run.cjs` 或 `bin/codebuddy`。检查文件位置和包名，无法验证发布者签名；留空沿用原环境变量和自动发现。启停与路径在下次插件激活时生效，不终止当前轮次。排序只影响本面板。「恢复默认」需保存。
- 插件和扩展服务在包根 `.state/` 下共享本机设置、启动路径、目录摘要及短期刷新请求。该目录应可写，仅供本机使用，不随 npm 包发布。服务仅监听回环地址，要求宿主授权。不要将 `.state/` 随整个本地目录分发。
- 开发：`npm ci --include=dev`，`npm run build`，`npm run check:panel`，`npm run typecheck`，`npm test`。另用 `BRIDGE_LIVE=1 node --test test/management.test.mjs` 在隔离目录执行两个已登录 CLI 的真实模型发现。桌面交互验收需在已授权的宿主内单独完成。

## v0.5 新增

- 两个提供商分别维护模型目录和会话映射。CodeBuddy 的推理档位通过 `thought_level` 下发。输入 `/codebuddy-refresh-models` 刷新目录。
- CodeBuddy 工具卡等到 `pending` 或终态才展示，避免显示分片命令。审批仅选择单次允许或拒绝；双向 ACP 请求可使用相同数字 ID。
- CodeBuddy 2.192.0 在停止后复用进程可能连带取消下一轮。插件在取消后回收该进程，下一轮通过 `session/load` 恢复，启动会多耗时几秒。
- Windows 实测：20 个 CodeBuddy 模型，DeepSeek low/max、Bash 单次允许和拒绝、宿主中断后恢复原会话并续聊通过。曾观察到官方 CLI 刷新成功，也曾出现 `session site mismatch` 后仍能对话。登录自然过期后的自动续期尚未验证。

## 审批与停止

只有 CLI 发起审批请求时，插件才调用宿主权限检查。宿主默认的通配允许规则也能匹配自定义动作。当前构建对本插件的 `codebuddy-cli` 请求增加检查：会话元数据 `permissions.mode` 为 `ask` 时，把 `allow` 改为 `ask`；原有 `deny` 保持拒绝。查询会话失败时拒绝，缺少模式时保留原判定。此检查不覆盖豆包。

如需对本项目 Build 代理显式要求询问，可将下列规则合并到项目 `opencode.json` 的相应数组中，保留已有规则并检查顺序。此规则也适用于 Build 的其他会话模式。不要用它替换已有的拒绝限制。

```json
{
  "agents": {
    "build": {
      "permissions": [
        { "action": "codebuddy-cli", "resource": "*", "effect": "ask" }
      ]
    }
  }
}
```

OpenChamber 2.12.1 桌面实测使用了上述规则。拒绝后工具卡可能只显示「工具调用未返回结果即结束」，可核对 `rejected -> reject`。待审批时界面隐藏停止按钮，双 Esc 无效；若只需阻止当前工具执行，选择拒绝。宿主中断另有 `session/cancel` 和 `permission request left unanswered` 日志。未加项目规则的询问转换已在模拟宿主中验证，尚未单独完成桌面验证。

## 升级与回退

1. 保留已验证的旧包、包摘要及原配置。核对 `package.json` 指定的入口和 `build/index.js`、`panel/main.js`、`service/main.js`，不要仅凭版本号选包。旧构建可能缺少审批检查。
2. 在独立目录安装和验证候选包。等当前任务结束后，将 OpenCode 插件和 OpenChamber 扩展一起切回同一份已验证的文件，重新加载。保留原目录及 `.state/`，避免跨版本直接覆盖状态。
3. 核对两侧模型列表、面板刷新和一次无副作用命令的审批。若预期询问却直接执行，暂停使用该构建。缺少可信旧包时，可在面板停用受影响的提供商并重新加载。

## 运行前提

1. OpenCode V2（本机验证：2.6.7）与 OpenChamber（本机验证：2.12.1 桌面版）。
2. Node.js（插件用它在 PATH 中找 `node` 来执行 CLI 的 `run.cjs`）。
3. 按需安装并登录。CodeBuddy：运行 `npm install -g @tencent-ai/codebuddy-code`，启动 `codebuddy`，输入 `/login` 完成授权。遇到 401 可先在官方 CLI 验证对话，再刷新模型。豆包：
   ```bash
   npm install -g @bytedance/doubao-cli
   doubao auth status   # 确认已登录；未登录先在终端执行 doubao login
   ```

## 安装（本地开发版）

在 `~/.config/opencode/opencode.json` 的 `plugins` 数组里加入插件目录的绝对路径，例如：

```json
"plugins": [
  "D:/projects/openchamber-cli-bridge"
]
```

首次发现模型约需几秒，目录缓存 6 小时。模型前缀为 `doubao-cli/` 和 `codebuddy-cli/`，数量以账号为准。

环境变量（可选）：

| 变量 | 作用 |
|---|---|
| `CLI_BRIDGE_CODEBUDDY_PERMISSION_MODE` | CodeBuddy 仅接受 `default`（默认）和 `plan` |
| `CODEBUDDY_CLI` | 指向 `@tencent-ai/codebuddy-code/bin/codebuddy` |
| `CLI_BRIDGE_PERMISSION_MODE` | 覆盖 CLI 权限模式：仅接受 `ask_risky`（默认）与 `ask_always`（更严格，验证审批中继用）；其它值忽略。仍不会使用 `always_allow` 或跳过审批参数 |
| `DOUBAO_CLI` | 覆盖 `run.cjs` 路径（默认从全局 npm 目录定位 `@bytedance/doubao-cli/scripts/run.cjs`） |
| `CLI_BRIDGE_NODE` | 覆盖执行 `run.cjs` 的 `node` 路径 |

## v0.4 新增

- **模型发现失败占位**：CLI 存在但模型发现失败（典型：未登录/登录失效）且无可用缓存时，不再发布 0 个模型，而是发布占位模型 `doubao-cli-models-unavailable`（显示名「豆包 CLI 未获取到模型 — 选择查看修复方法」）；选中后直接返回排查说明（`doubao auth status` / `doubao login` / `/doubao-refresh-models`）。登录恢复后再次发现成功会清除占位并重新发布真实模型；已有旧缓存时保留旧目录只记日志。
- **登录失效提示**：CLI 退出或返回错误时，stderr 尾部会并入错误信息；若信息像登录失效（`401`、`unauthorized`、`未登录`、`登录过期` 等）且未包含 `doubao login`，自动追加一行修复提示（不重复追加）。进程中途退出时的 stderr 也会并入错误。
- **稳定性验证资产**：新增 `test/fake-acp.mjs`（不联网的脚本化 ACP 代理，可按提示词注入慢响应、忽略取消、崩溃、401、权限询问、启动失败，并记录 pid 与生命周期事件）与 `test/stability-harness.mjs`，覆盖：发现失败占位与恢复、并行双会话隔离、进程树回收、轮次中途崩溃后 `session/load` 恢复、取消后同进程续聊、8 秒看门狗强杀挂起 CLI 后下一轮恢复。
- **真实 CLI / OpenCode 验证**：双会话并行隔离（独立 ACP 会话与子进程，互不串话）、取消后同一会话继续追问保持上下文、关闭插件后模型列表无 `doubao-cli/*` 且其他提供商仍在、重新启用后恢复 21 个模型且原会话经 `session/load` 续聊答出标记、测试会话删除后无残留 CLI 进程。
- 单测增至 21 条；`live-harness.mjs` 新增 `stability` 模式。

## v0.3 新增

- **工具卡片**：ACP `tool_call` / `tool_call_update` 映射为 provider-executed 的 `tool-call` + `tool-result` 流片段（OpenCode 只渲染、不执行）。工具名取稳定的 `doubao_<kind>`（`title` 会变，放进输入 JSON 与 `locations`/`rawInput` 一起展示）；每个调用只宣告一次、终态只结算一次，重复终态更新忽略；轮次结束时仍未结算的调用补发 `isError` 结果；去重命中重放缓存时一并重放工具片段。
- **权限审批中继**：豆包的 `session/request_permission` 以 `doubao-cli` 动作交给 `ctx.permission.assert`。宿主判为 `ask` 才会显示审批。插件仅选择单次允许或拒绝，不传 `save`；宿主中断时撤下待审批请求。
- **权限模式**：默认仍为 `ask_risky`；`CLI_BRIDGE_PERMISSION_MODE` 只接受 `ask_risky` / `ask_always`，其它值忽略并记日志；仍禁用 `always_allow` 与 `--dangerously-bypass-approvals-and-sandbox`。
- **停止完善**：宿主中断与生命周期事件走同一取消路径：中断待审批断言、发送 `session/cancel`，不向 CLI 写 `cancelled` 应答；8 秒看门狗内 `session/prompt` 未结束则回收 CLI 进程树，下一轮按 `session/load` 恢复；停止发生在会话准备/模型下发阶段时不再发送 prompt；被取消的轮次不写入去重结果缓存。
- 单测增至 19 条；`live-harness.mjs` 的 `tool` 模式打印工具片段，新增 `permission`（拒绝/允许）与 `cancel-permission`（审批待定中停止）模式。

## v0.2 新增

- **推理强度变体**：发现模型时逐个选中每个模型，读取 CLI 的 `effort` 可选档位（3–5 档，因模型而异），发布为该模型的 OpenCode 变体（变体 ID 即档位值，如 `low` / `medium` / `high` / `xhigh` / `max`）；模型默认 `settings.effort` 为 CLI 报告的默认档位（`high`），对应 OpenCode 的 Default 变体。选择变体时用 `-m doubao-cli/<模型>#<档位>` 或在界面里选。
- **对话前下发并校验**：每轮 `session/prompt` 前，模型变化时 `session/set_model`，强度变化时 `session/set_config_option(configId="effort", value)`，并核对 CLI 报告的 `currentValue`；不一致直接报错，不把请求发给错误档位。不存在的变体由 OpenCode 自己拒绝（`VariantUnavailableError`）。
- **会话持久化与恢复**：每个 OpenCode 会话的映射（`acpSessionId` + `cwd`）写入 `ctx.storage` 键 `cli-bridge/doubao-cli/session/<sessionID>`。插件重载、服务重启或 CLI 子进程意外退出后，下一轮用 `session/load` 重新打开同一个 CLI 会话，历史不丢；`session/load` 回放的历史更新在加载期间被丢弃，不会混进本轮输出。恢复失败（例如 CLI 侧会话已被删除）则回退到 `session/new`。
- **新会话的历史种子**：CLI 会话是新建的（例如从其他提供商中途切过来、或恢复失败）时，首轮把此前对话以纯文本摘要附在用户消息前，让 CLI 知道上下文；恢复成功的会话不附。
- **工作目录**：子进程 `-C` 与 `session/new`/`session/load` 的 `cwd` 取自 OpenCode 会话所在目录；收到 `session.moved` 事件时丢弃旧目录的子进程，下一轮按新目录开新会话。
- **动态刷新**：目录缓存 6 小时 TTL，启动时后台刷新；`/doubao-refresh-models` 命令强制重新发现并触发 `provider.reload()` 重新发布（含变体）。
- **日志**：插件日志经 OpenCode 的 Effect 日志器输出，前缀 `[cli-bridge]`（如 `effort set: low`、`acp session resumed: …`）。

## v0.1 已实现

- 注册提供商 `doubao-cli`，显示名「豆包 CLI」，`activation: enabled`。
- 模型发现：启动一次 `doubao acp serve` → `initialize` → `session/new`，读取 `configOptions[id=model]` 与各模型 `effort` 档位。同一服务进程内多位置共享一次发现（模块级共享目录 + 存储缓存）。
- 若找不到 CLI / node：发布单个占位模型，选择后直接返回修复说明，不启动任何子进程。
- 模型选择：每次对话前用 `session/set_model` 下发所选模型，并核对 CLI 的 `config_option_update.currentValue`；不一致时报错。
- 任务派发：每个 OpenCode 会话独占一个 `doubao acp serve` 子进程（`-C <会话目录>`、`--permission-mode ask_risky`），按需启动。
- 流式回传：`agent_message_chunk` → 文本流，`agent_thought_chunk` → 推理流，结束映射 `stopReason` 为 `stop` / `length` / `other`。
- 不重复执行：
  - 同一会话的轮次串行；
  - 用 `context` 钩子把请求的消息 ID 写入 `providerOptions["doubao-cli"].messages`，同一消息 ID 再次请求时直接重放缓存结果，不再调用 CLI；
  - `retry` 钩子拒绝宿主重试；
  - 标题请求本地生成；`context` 钩子清空 OpenCode 的系统提示与工具表（CLI 用自己的 agent loop 与工具）。
- 停止：宿主中断流时发送 `session/cancel`（或订阅 `session.execution.interrupted/failed` 事件取消）。
- 清理：`session.deleted` 终止对应进程并清除会话映射；插件卸载 finalizer 在 Windows 上用 `taskkill /T /F` 杀掉整个进程树（保留映射供下次 `session/load`）。
- 权限：`ask_risky` 启动；v0.1/v0.2 未接 OpenCode 审批，CLI 发来的 `session/request_permission` 一律拒绝（v0.3 起由审批中继取代）。

## 已知限制

- 会话恢复依赖 CLI 侧仍保留该 ACP 会话；CLI 侧历史被清掉时自动退回新会话并附带文本历史种子（精度低于原生会话）。
- 权限请求只中继 `session/request_permission`；其他 agent→client 请求（fs/terminal）按 ACP 错误回复。审批动作分别为 `doubao-cli` 和 `codebuddy-cli`。命令文本是否可见取决于 CLI 提供的参数。
- 取消看门狗的强杀路径（8 秒未结束回收进程树）已用假 ACP CLI 的挂起场景验证；真实豆包 CLI 尚未出现挂死需强杀的场景（实测权限待审批取消约 8 秒内由 CLI 自行返回 `cancelled`）。
- **CLI 自身行为（非插件串话）**：豆包 CLI 2.41.1 内置记忆类工具（工具卡片显示 kind `other`，「正在使用相关工具」）。提示词出现「记住暗号」等表述时，CLI 会把内容写入跨 ACP 会话共享的记忆，其他会话读取时能看到；直连 ACP 的双进程探针可复现，与插件无关。
- 豆包 CLI 的 Edit 工具终态 `tool_call_update` 不含 ACP `diff` 内容块（只有 `rawOutput:""`），因此插件无法画出原生文件变更卡片；编辑参数（`old_string`/`new_string`/`file_path`）在工具卡片输入里可见。
- 压缩（compaction）、辅助生成（generate）请求会被明确拒绝；标题请求由插件本地生成。
- 仅文本输入；图片附件不会发送给 CLI。
- 仅 Windows 做过实机验证（进程树回收使用 `taskkill`，POSIX 分支为 `SIGTERM`）。

## 开发与验证

```bash
cd openchamber-cli-bridge
npm install --include=dev      # 本机 NODE_ENV=production 时 devDependencies 默认被跳过
npm run typecheck              # tsc --noEmit
npm test                       # 离线单测（node:test）
node test/stability-harness.mjs # 假 ACP CLI 稳定性套件：发现失败/隔离/崩溃/取消恢复/看门狗强杀/进程回收
# 真实 CLI 联调：先设置 BRIDGE_TEST_DIR 为可写的独立测试目录。
node test/live-harness.mjs "${BRIDGE_TEST_DIR:?请指定测试目录}" basic
# 其他模式：effort、resume、seed、tool、cancel-permission、cancel、stability。
# permission deny 和 permission allow 使用桩审批；allow 会创建测试文件。
```

OpenCode 侧验证：

```bash
opencode models | grep '^doubao-cli/'
opencode run --standalone -m "doubao-cli/seed-2-2-preview#low" "只回复两个字：收到"
opencode run --standalone -s <sessionID> -m doubao-cli/seed-2-2-preview "刚才的暗号是什么？"   # 新进程 → session/load 恢复
```

### 豆包 CLI 2.41.1 实测注意

- `doubao -p`、`doubao model list` 在 stdout 为管道时会报 `internal_error: 无法启动主任务` / `overlapped output handles`（原生日志 `main worker creation failed`）。`doubao acp serve --permission-mode ask_risky -C <dir>` 走 stdio 管道正常，因此本插件只用 ACP 入口。
- `session/new` 偶发返回 `所选权限模式不可用。`（不同权限模式都可能出现）；同一进程内短延迟重试即可恢复，`AcpClient.newSession` / `loadSession` 已做最多 4 次重试。
- 每个模型的 `effort` 档位不同（`low,medium,high` / `low,high,max` / `low,medium,high,xhigh,max` 等），默认都是 `high`；`session/set_model` 返回前会先发 `config_option_update` 报告新模型的档位。
- `session/load` 成功后会先回放历史更新（`user_message_chunk`、`tool_call`、`agent_message_chunk` 等），调用方必须在加载期间丢弃这些回放。
- 工具事件：`tool_call` 没有 `name` 与 `rawInput`，首条 `title` 常为「继续处理任务中」，后续 `tool_call_update` 才给出真实标题（`kind` 可能把 PowerShell 命令标为 `read`）；终态结果在 `content[].content.text` 与 `rawOutput`，同一终态更新可能重复到达。
- 权限请求：Bash 提权请求的 `toolCall = {toolCallId, title:"Bash", kind:"execute"}` 与流式工具调用 id 不同且不含 `rawInput`；Write 请求的 `toolCallId` 与流式调用一致并带 `rawInput.file_path` 与 `locations`；选项可能是 `allow_once / reject / reject_and_stop`（后两者都是 `reject_once`）或 `allow_once / reject_once`。
- `ask_risky` 下实测 echo、工作区内写/删、父目录写、临时目录写均未触发审批；`ask_always` 下 Write 与 Bash 提权都会询问。验证审批中继用 `CLI_BRIDGE_PERMISSION_MODE=ask_always`。
- 停止：普通生成取消约 1.4 秒返回 `cancelled`；权限待审批时只发 `session/cancel` 约 10 秒内返回 `cancelled`；若先回 `{outcome:"cancelled"}` 再 `session/cancel` 会挂住（20 秒未返回），因此取消时不向 CLI 写应答。
- 并发会话：每个 ACP 会话是独立子进程时上下文互不串扰（用不含「记住」的标记提示词验证：A 答 `MARK-A1`、B 答 `MARK-B2`）；含「记住暗号」的提示会触发 CLI 内置记忆工具，属于 CLI 跨会话共享行为（见已知限制）。
- Edit 工具：`tool_call_update` 终态无 `content`/`diff` 块，`rawOutput` 为空字符串；文件实际已被修改，编辑内容只在 `rawInput` 中。
- 登录失效：模型发现失败（空 profile 或 CLI 退出 code=1）时日志为 `[cli-bridge] model discovery failed: …`；修复后发布 `doubao-cli-models-unavailable` 占位，选中直接返回排查说明。

## 目录

```
src/config.ts          常量、请求头名、占位模型
src/profiles.ts        双提供商标识、权限模式、配置项和缓存键
src/runtime.ts         定位 node 与两个 CLI 的入口
src/acp.ts             ACP stdio JSON-RPC 客户端（initialize/session/new/session/load/set_model/set_config_option/prompt/cancel）
src/bridge.ts          共享模型目录（含 effort）、每会话 ACP 子进程、会话映射持久化与恢复、轮次串行与去重、中止
src/convert.ts         TurnEvent → LanguageModelV3 流片段（文本、推理、工具卡片）
src/language-model.ts  LanguageModelV3 适配、按 generation 路由、历史种子
src/index.ts           Plugin.define 入口：注册提供商与变体、hooks、命令、权限断言中继、事件订阅、finalizer
test/unit.test.mjs     离线单测
test/fake-acp.mjs      脚本化假 ACP 代理（稳定性故障注入，不联网）
test/stability-harness.mjs 假 ACP 稳定性套件
test/live-harness.mjs  真实 CLI 联调脚本（basic/effort/resume/seed/tool/permission/cancel/cancel-permission/stability）
```

## 许可证

MIT（见 `LICENSE`）。参考项目与致谢见 `NOTICE.md`（均为 MIT）。
