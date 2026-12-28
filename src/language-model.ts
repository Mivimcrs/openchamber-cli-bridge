// LanguageModelV3 adapter for a CLI-bridge provider (doubao-cli, codebuddy-cli, ...).
//
// A request is routed by the provider-scoped headers the plugin's `model.request` hook
// wrote (kind, live generation) plus the OpenCode session id core sets itself. The
// model holds no runtime of its own: OpenCode caches one model object per location and
// reuses it after a plugin reload, so each request resolves the live bridge instead.

import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3Prompt,
  LanguageModelV3StreamPart,
  LanguageModelV3StreamResult,
} from "@ai-sdk/provider"
import type { BridgeManager } from "./bridge.ts"
import { KIND_HEADER, MESSAGES_OPTION, ROUTE_HEADER, SESSION_HEADER, parseKind } from "./config.ts"
import { EMPTY_USAGE, make as converter, type TurnEvent } from "./convert.ts"
import { DOUBAO_PROFILE, type ProviderProfile } from "./profiles.ts"

/** Live bridge per plugin activation. A reloaded plugin registers a new generation. */
const live = new Map<string, BridgeManager>()

export function registerBridge(generation: string, bridge: BridgeManager): void {
  live.set(generation, bridge)
}

export function retireBridge(generation: string): void {
  live.delete(generation)
}

function noGenerationMessage(toolLabel: string): string {
  return (
    "openchamber-cli-bridge: 当前请求没有对应的存活插件实例（插件可能刚被重载）。" +
    `请重试，或重载该位置/重启 OpenCode 服务。未向 ${toolLabel} 发送任何内容。`
  )
}

export class CliLanguageModel implements LanguageModelV3 {
  readonly specificationVersion = "v3" as const
  readonly provider: string
  readonly supportedUrls: Record<string, RegExp[]> = {}
  readonly modelId: string
  readonly profile: ProviderProfile

  constructor(profile: ProviderProfile, modelId: string) {
    this.profile = profile
    this.provider = profile.id
    this.modelId = modelId
  }

  async doGenerate(_options: LanguageModelV3CallOptions): Promise<never> {
    throw new Error(`openchamber-cli-bridge: ${this.profile.toolLabel} 提供商只支持流式请求，不支持非流式生成。`)
  }

  async doStream(options: LanguageModelV3CallOptions): Promise<LanguageModelV3StreamResult> {
    if (this.modelId === this.profile.missingModel.id) {
      return { stream: placeholderAnswer(this.profile.missingModel.text) }
    }
    if (this.modelId === this.profile.unavailableModel.id) {
      return { stream: placeholderAnswer(this.profile.unavailableModel.text()) }
    }
    const abort = new AbortController()
    const signal = options.abortSignal ? AbortSignal.any([abort.signal, options.abortSignal]) : abort.signal
    const headers = options.headers ?? {}
    const sessionID = headers[SESSION_HEADER]
    if (!sessionID) {
      return { stream: refused("openchamber-cli-bridge: 请求缺少 OpenCode 会话 ID，已拒绝。") }
    }
    const kind = parseKind(headers[KIND_HEADER])
    if (kind !== "primary") {
      return {
        stream: refused(
          `openchamber-cli-bridge: 当前版本只处理主对话请求，不处理 ${kind ?? "未知"} 请求（例如自动标题、压缩或辅助生成）。`,
        ),
      }
    }
    const generation = headers[ROUTE_HEADER]
    const bridge = generation ? live.get(generation) : undefined
    if (!bridge) return { stream: refused(noGenerationMessage(this.profile.toolLabel)) }
    const text = lastUserText(options.prompt)
    if (!text) {
      return { stream: refused(`openchamber-cli-bridge: 请求中没有可发送给 ${this.profile.toolLabel} 的用户文本。`) }
    }
    const settings = providerSettings(options.providerOptions?.[this.provider])
    const historySeed = conversationSeed(options.prompt)
    return {
      stream: this.stream({
        bridge,
        sessionID,
        text,
        model: this.modelId,
        ...(settings.effort === undefined ? {} : { effort: settings.effort }),
        ...(settings.messageKey === undefined ? {} : { messageKey: settings.messageKey }),
        ...(historySeed === undefined ? {} : { historySeed }),
        signal,
        abort,
      }),
    }
  }

  private stream(input: {
    readonly bridge: BridgeManager
    readonly sessionID: string
    readonly text: string
    readonly model: string
    readonly effort?: string
    readonly messageKey?: string
    readonly historySeed?: string
    readonly signal: AbortSignal
    readonly abort: AbortController
  }): ReadableStream<LanguageModelV3StreamPart> {
    const state = { cancelled: false, closed: false, task: Promise.resolve() as Promise<unknown> }
    return new ReadableStream<LanguageModelV3StreamPart>({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings: [] })
        const convert = converter()
        const close = () => {
          if (state.closed) return
          state.closed = true
          try {
            controller.close()
          } catch {
            // already closed by the host
          }
        }
        const emit = (event: TurnEvent) => {
          if (state.cancelled || state.closed) return
          for (const part of convert(event)) controller.enqueue(part)
        }
        state.task = input.bridge
          .runTurn({
            sessionID: input.sessionID,
            ...(input.messageKey === undefined ? {} : { messageKey: input.messageKey }),
            model: input.model,
            ...(input.effort === undefined ? {} : { effort: input.effort }),
            ...(input.historySeed === undefined ? {} : { historySeed: input.historySeed }),
            text: input.text,
            signal: input.signal,
            emit,
          })
          .then(
            () => {
              if (!state.cancelled) close()
            },
            (error) => {
              if (state.cancelled || state.closed) return
              controller.enqueue({ type: "error", error })
              close()
            },
          )
      },
      cancel: () => {
        state.cancelled = true
        input.abort.abort()
        return state.task.then(() => undefined)
      },
    })
  }
}

/** Doubao-flavoured name kept for existing callers and tests. */
export class DoubaoLanguageModel extends CliLanguageModel {
  constructor(modelId: string) {
    super(DOUBAO_PROFILE, modelId)
  }
}

/** The last user message's text in the prompt OpenCode built for this request. */
export function lastUserText(prompt: LanguageModelV3Prompt): string {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index]
    if (!message || message.role !== "user") continue
    const text = messageText(message)
    if (text.length > 0) return text
  }
  return ""
}

function messageText(message: LanguageModelV3Prompt[number]): string {
  if (typeof message.content === "string") return message.content.trim()
  const parts: string[] = []
  for (const part of message.content) {
    if (part.type === "text" && typeof part.text === "string") parts.push(part.text)
  }
  return parts.join("\n").trim()
}

/**
 * Plain-text transcript of the conversation before the newest user message. Only used
 * when a CLI session is created fresh (e.g. switching from another provider mid-thread,
 * or a failed resume), so the official CLI still knows what the thread is about.
 */
export function conversationSeed(prompt: LanguageModelV3Prompt, limit = 12000): string | undefined {
  let lastUserIndex = -1
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    if (prompt[index]?.role === "user") {
      lastUserIndex = index
      break
    }
  }
  if (lastUserIndex <= 0) return undefined
  const lines: string[] = []
  for (let index = 0; index < lastUserIndex; index += 1) {
    const message = prompt[index]
    if (!message) continue
    const text = messageText(message)
    if (!text) continue
    if (message.role === "user") lines.push(`[用户] ${text}`)
    else if (message.role === "assistant") lines.push(`[助手] ${text}`)
  }
  if (lines.length === 0) return undefined
  let transcript = lines.join("\n")
  if (transcript.length > limit) transcript = transcript.slice(transcript.length - limit)
  return `以下是本会话此前的对话记录（来自其他模型，仅供了解上下文，不要逐条复述）：\n${transcript}\n---`
}

/** Model/provider options this plugin reads from `providerOptions["doubao-cli"]`. */
export function providerSettings(value: unknown): { effort?: string; messageKey?: string } {
  if (!value || typeof value !== "object") return {}
  const record = value as Record<string, unknown>
  const effort = typeof record.effort === "string" && record.effort.length > 0 ? record.effort : undefined
  const messages = Array.isArray(record[MESSAGES_OPTION])
    ? (record[MESSAGES_OPTION] as unknown[]).filter((id): id is string => typeof id === "string" && id.length > 0)
    : []
  const messageKey = messages.length > 0 ? messages[messages.length - 1] : undefined
  return {
    ...(effort === undefined ? {} : { effort }),
    ...(messageKey === undefined ? {} : { messageKey }),
  }
}

/** A request that never runs: one error part and one finish, then the end. */
function refused(message: string): ReadableStream<LanguageModelV3StreamPart> {
  return new ReadableStream<LanguageModelV3StreamPart>({
    start: (controller) => {
      controller.enqueue({ type: "error", error: new Error(message) })
      controller.enqueue({ type: "finish", finishReason: { unified: "error", raw: "refused" }, usage: EMPTY_USAGE })
      controller.close()
    },
  })
}

/** The answer a placeholder model streams: one text block and a clean `stop`. */
function placeholderAnswer(text: string): ReadableStream<LanguageModelV3StreamPart> {
  return new ReadableStream<LanguageModelV3StreamPart>({
    start: (controller) => {
      controller.enqueue({ type: "stream-start", warnings: [] })
      controller.enqueue({ type: "text-start", id: "placeholder" })
      controller.enqueue({ type: "text-delta", id: "placeholder", delta: text })
      controller.enqueue({ type: "text-end", id: "placeholder" })
      controller.enqueue({ type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: EMPTY_USAGE })
      controller.close()
    },
  })
}
