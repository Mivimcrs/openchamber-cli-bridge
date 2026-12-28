// Turn events → AI SDK v3 stream parts.
// Text and reasoning stream as blocks; tool calls are provider-executed cards: the CLI
// runs its own tools, so the host only renders them (`providerExecuted: true`).

import type { LanguageModelV3StreamPart, LanguageModelV3Usage } from "@ai-sdk/provider"

export type FinishReason = "stop" | "length" | "tool-calls" | "other"

export type TurnEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | { readonly type: "tool-call"; readonly id: string; readonly tool: string; readonly input: unknown }
  | {
      readonly type: "tool-result"
      readonly id: string
      readonly tool: string
      readonly text: string
      readonly isError: boolean
    }
  | { readonly type: "finish"; readonly reason: FinishReason; readonly raw: string | undefined }

export const EMPTY_USAGE: LanguageModelV3Usage = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
}

/** Stateful converter: one instance per stream. */
export function make(): (event: TurnEvent) => LanguageModelV3StreamPart[] {
  let block: { kind: "text" | "reasoning"; id: string } | undefined
  let counter = 0
  let finished = false

  function close(): LanguageModelV3StreamPart[] {
    if (!block) return []
    const closed = { type: `${block.kind}-end`, id: block.id } as LanguageModelV3StreamPart
    block = undefined
    return [closed]
  }

  function open(kind: "text" | "reasoning"): LanguageModelV3StreamPart[] {
    if (block?.kind === kind) return []
    const parts = close()
    block = { kind, id: `${kind}-${++counter}` }
    parts.push({ type: `${kind}-start`, id: block.id } as LanguageModelV3StreamPart)
    return parts
  }

  return (event) => {
    if (finished) return []
    switch (event.type) {
      case "text": {
        if (event.text.length === 0) return []
        const parts = open("text")
        parts.push({ type: "text-delta", id: block!.id, delta: event.text })
        return parts
      }
      case "reasoning": {
        if (event.text.length === 0) return []
        const parts = open("reasoning")
        parts.push({ type: "reasoning-delta", id: block!.id, delta: event.text })
        return parts
      }
      case "tool-call": {
        return [
          ...close(),
          {
            type: "tool-call",
            toolCallId: event.id,
            toolName: event.tool,
            input: JSON.stringify(event.input ?? {}),
            providerExecuted: true,
          },
        ]
      }
      case "tool-result": {
        return [
          ...close(),
          {
            type: "tool-result",
            toolCallId: event.id,
            toolName: event.tool,
            result: event.text,
            isError: event.isError,
          },
        ]
      }
      case "finish": {
        finished = true
        return [...close(), { type: "finish", finishReason: { unified: event.reason, raw: event.raw }, usage: EMPTY_USAGE }]
      }
    }
  }
}

/** The ACP `stopReason` in the AI SDK's vocabulary. */
export function finishReason(stopReason: string | undefined): FinishReason {
  switch (stopReason) {
    case "end_turn":
    case "cancelled":
    case "refusal":
    case "max_turn_requests":
      return "stop"
    case "max_tokens":
      return "length"
    default:
      return "other"
  }
}
