// OpenChamber CLI Bridge — OpenCode V2 provider plugin entry.
//
// Registers one OpenCode provider per official CLI profile (doubao-cli, codebuddy-cli),
// publishes the models the installed CLI reports with one variant per reasoning effort
// level, serves requests through the CLI's ACP server, streams text/reasoning/tool cards
// back, resumes CLI sessions across reloads and vetoes host retries so a turn is never
// replayed.

import { randomUUID } from "node:crypto"
import { Model, Plugin, Provider } from "@opencode/plugin/effect"
import { Cause, Effect, Exit, Fiber, Stream } from "effect"
import {
  BridgeManager,
  type DiscoveredModel,
  type PermissionAssertInput,
  type PermissionDecision,
} from "./bridge.ts"
import {
  KIND_HEADER,
  MESSAGES_OPTION,
  PACKAGE_NAME,
  PLUGIN_ID,
  PROVIDER_PACKAGE,
  ROUTE_HEADER,
} from "./config.ts"
import { CliLanguageModel, registerBridge, retireBridge } from "./language-model.ts"
import { CODEBUDDY_PERMISSION_ACTION, DOUBAO_PROFILE, PROVIDER_PROFILES, type ProviderProfile } from "./profiles.ts"
import { defaults, loadSettings, validScript, type Id } from "./management.ts"
import { linkPanel } from "./panel-link.ts"

/** Provider and model entries published for the current catalog. */
export function buildProviderEntries(
  models: readonly DiscoveredModel[],
  generation: string,
  profile: ProviderProfile = DOUBAO_PROFILE,
): {
  info: Provider.Info
  models: Model.Info[]
} {
  const providerID = Provider.ID.make(profile.id)
  const info = {
    ...Provider.Info.empty(providerID),
    name: profile.name,
    activation: "enabled",
    package: PROVIDER_PACKAGE,
  } as unknown as Provider.Info
  const entries = models.map((model) => {
    const defaults = Model.Info.default(providerID, Model.ID.make(model.id))
    const defaultEffort = model.defaultEffort
    return {
      ...defaults,
      name: model.name,
      package: PROVIDER_PACKAGE,
      // Inert marker: OpenCode caches LanguageModel objects by model settings and never
      // evicts them on plugin reload, so a fresh generation forces a cache miss. The
      // effort here is what OpenCode's `Default` variant sends (the CLI's own default).
      settings: {
        bridgeGeneration: generation,
        ...(defaultEffort === undefined ? {} : { effort: defaultEffort }),
      },
      capabilities: {
        ...defaults.capabilities,
        tools: true,
        input: ["text"],
        output: ["text"],
      },
      variants: model.efforts.map((level) => ({
        id: Model.VariantID.make(level),
        settings: { effort: level },
      })),
    } as unknown as Model.Info
  })
  return { info, models: entries }
}

export const REFRESH_COMMAND = {
  name: DOUBAO_PROFILE.refreshCommand,
  description: "重新从豆包 CLI 获取可用模型与推理强度档位",
} as const

/** Unwrap OpenCode's title prompt (`Here is the first message ... <message>…</message>`). */
export function unwrapTitlePrompt(text: string): string {
  const message = /<message>([\s\S]*?)<\/message>/i.exec(text)
  if (message?.[1]) return message[1].trim()
  const conversation =
    /<conversation>\s*(?:Original request:\s*)?([\s\S]*?)(?:\r?\n\r?\nRecent conversation:|<\/conversation>)/i.exec(text)
  if (conversation?.[1]) return conversation[1].trim()
  return text
}

/** A one-line session title from the first user message, so no title request reaches the CLI. */
export function summarizeTitle(messages: readonly any[]): string | undefined {
  for (const message of messages) {
    if (message?.role !== "user" || !Array.isArray(message.content)) continue
    const raw = message.content
      .filter((part: any) => part?.type === "text" && typeof part.text === "string")
      .map((part: any) => part.text)
      .join(" ")
    const text = unwrapTitlePrompt(raw).replace(/\s+/g, " ").trim()
    if (!text) continue
    return text.length > 60 ? `${text.slice(0, 57)}...` : text
  }
  return undefined
}

export function needsCodeBuddyCheck(event: { action: string; effect: string; metadata?: Record<string, unknown> }) {
  return event.action === CODEBUDDY_PERMISSION_ACTION &&
    event.metadata?.provider === PACKAGE_NAME && event.effect === "allow"
}

export function requireAsk(event: { effect: string }, permissions: unknown) {
  if (event.effect === "allow" && permissions && typeof permissions === "object" &&
      "mode" in permissions && permissions.mode === "ask") event.effect = "ask"
}

export default Plugin.define({
  id: PLUGIN_ID,
  effect: (ctx) =>
    Effect.gen(function* () {
      const generation = randomUUID()

      const effectContext = yield* Effect.context<never>()
      const log = (message: string) => {
        Effect.runForkWith(effectContext)(Effect.logInfo(`[cli-bridge] ${message}`))
      }
      const warn = (message: string) => {
        Effect.runForkWith(effectContext)(Effect.logWarning(`[cli-bridge] ${message}`))
      }

      const directoryOf = (sessionID: string): Promise<string> =>
        Effect.runPromise(
          ctx.session.get({ sessionID } as Parameters<typeof ctx.session.get>[0]).pipe(
            Effect.map((session: any) => {
              const dir = session?.location?.directory
              return typeof dir === "string" && dir.length > 0 ? dir : ctx.location.directory
            }),
          ),
        ).catch(() => ctx.location.directory)

      // The desktop mode hook only handles decisions already evaluated as ask.
      yield* ctx.permission.hook("evaluate", (event) => {
        if (!needsCodeBuddyCheck(event)) return Effect.void
        return ctx.session.get({ sessionID: event.sessionID }).pipe(
          Effect.map(info => {
            requireAsk(event, info.metadata?.permissions)
            if (event.effect === "ask") log("[codebuddy-cli] session ask: allow -> ask")
          }),
          Effect.catch(() => Effect.sync(() => {
            event.effect = "deny"
            warn("[codebuddy-cli] session mode unavailable; denied")
          })),
        )
      })

      // Relay a CLI approval ask to OpenCode's own permission prompt. The assertion runs
      // as its own fiber so a stopped turn interrupts it and the host removes the ask.
      const assertPermission = async (input: PermissionAssertInput, signal: AbortSignal): Promise<PermissionDecision> => {
        const fiber = Effect.runFork(
          ctx.permission.assert(input as unknown as Parameters<typeof ctx.permission.assert>[0]),
        )
        const interrupt = () => {
          Effect.runFork(Fiber.interrupt(fiber))
        }
        if (signal.aborted) interrupt()
        else signal.addEventListener("abort", interrupt, { once: true })
        try {
          const exit = await Effect.runPromise(Fiber.await(fiber))
          if (Exit.isSuccess(exit)) return "allowed"
          if (Cause.hasInterrupts(exit.cause)) return "interrupted"
          if (Cause.hasDies(exit.cause)) return "rejected"
          return "denied"
        } finally {
          signal.removeEventListener("abort", interrupt)
        }
      }

      const storage = {
        get: (key: string) => Effect.runPromise(ctx.storage.get(key)),
        set: (key: string, value: unknown) => Effect.runPromise(ctx.storage.set(key, value as never)),
        remove: (key: string) => Effect.runPromise(ctx.storage.remove(key)),
      }

      const managers: Array<{ profile: ProviderProfile; bridge: BridgeManager; routeKey: string; runtime?: { node: string; script: string } }> = []
      let settings = defaults()
      try { settings = loadSettings() } catch { warn("管理设置不可读，已回退默认配置") }
      for (const profile of PROVIDER_PROFILES) {
        const id = profile.id as Id
        const options = settings.providers[id]
        if (!options.enabled) continue
        const key = id === "doubao-cli" ? "DOUBAO_CLI" : "CODEBUDDY_CLI"
        const resolved = !validScript(id, options.script) ? { error: "指定的 CLI 路径已失效" } :
          profile.resolveRuntime(options.script ? { ...process.env, [key]: options.script } : process.env)
        const runtime = "runtime" in resolved ? resolved.runtime : undefined
        const runtimeError = "error" in resolved ? resolved.error : undefined
        if (runtimeError !== undefined) log(`[${profile.id}] runtime unavailable: ${runtimeError}`)

        const bridge = new BridgeManager({
          profile,
          ...(runtime === undefined ? {} : { runtime }),
          ...(runtimeError === undefined ? {} : { runtimeError }),
          directory: ctx.location.directory,
          directoryOf,
          storage,
          assertPermission,
          log: (message: string) => log(`[${profile.id}] ${message}`),
        })
        // Each provider gets its own live-bridge key, carried in the request route header.
        const routeKey = `${profile.id}:${generation}`
        registerBridge(routeKey, bridge)
        managers.push({ profile, bridge, routeKey, ...(runtime === undefined ? {} : { runtime }) })
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            retireBridge(routeKey)
            await bridge.disposeAll()
          }),
        )
        yield* Effect.promise(() => bridge.loadCache())
      }

      const publishStatus = new Map<string, () => void>()
      for (const { profile, bridge, routeKey, runtime } of managers) {
        const providerID = profile.id
        const id = providerID as Id
        const panel = linkPanel(id, settings.providers[id], runtime?.script, bridge, warn)
        publishStatus.set(id, panel.publish)
        yield* Effect.addFinalizer(() => Effect.sync(panel.close))

        yield* ctx.provider.transform((editor) => {
          if (editor.get(providerID)) editor.remove(providerID)
          const entries = buildProviderEntries(bridge.models, generation, profile)
          editor.add({ info: entries.info, models: entries.models })
        })

        // Both hooks are provided so the provider's models always resolve to this adapter.
        yield* ctx.aisdk.hook(
          "sdk",
          (event) => {
            if (event.package !== PACKAGE_NAME) return Effect.void
            event.sdk = { languageModel: (modelID: string) => new CliLanguageModel(profile, modelID) }
            return Effect.void
          },
          { providerID },
        )
        yield* ctx.aisdk.hook(
          "language",
          (event) => {
            const id = String((event.model as any)?.modelID ?? (event.model as any)?.id ?? "")
            event.language = new CliLanguageModel(profile, id)
            return Effect.void
          },
          { providerID },
        )

        // The request kind and live bridge key travel as provider-scoped headers; the
        // session id is core's own header on every model request.
        yield* ctx.session.hook(
          "model.request",
          (event) =>
            Effect.sync(() => {
              event.headers[KIND_HEADER] = event.kind
              event.headers[ROUTE_HEADER] = routeKey
            }),
          { providerID },
        )

        // OpenCode's own system prompt and tool schemas stay out of the CLI's way: the
        // official CLI runs its own agent loop and tools. The request's message ids ride
        // along as a provider option so a duplicate request can be recognised.
        yield* ctx.session.hook(
          "context",
          (event) =>
            Effect.sync(() => {
              if (event.model.providerID !== providerID) return
              const ids = event.messages
                .map((message) => message.id)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
              event.options[MESSAGES_OPTION] = ids
              event.system = []
              event.tools = {}
            }),
          { providerID },
        )

        // The CLI owns its loop; replaying a turn here could repeat a command or an edit.
        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.sync(() => {
              event.decision = { retry: false }
            }),
          { providerID },
        )

        // Answer titles locally so no auxiliary request is sent to the CLI.
        yield* ctx.session.hook(
          "title",
          (event) =>
            Effect.sync(() => {
              if (event.result) return
              const title = summarizeTitle(event.messages)
              if (title) event.result = title
            }),
          { providerID },
        )

        const unsubscribe = bridge.onCatalogChanged(() => {
          Effect.runFork(ctx.provider.reload().pipe(Effect.catch(() => Effect.void)))
        })
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe))

        // First activation with no cache: discover the account's models in the background.
        // The shared catalog notifies every activation (including this one) to republish.
        yield* Effect.forkScoped(
          Effect.promise(async () => {
            try {
              await bridge.refreshModels(false)
              panel.publish()
            } catch (error) {
              warn(`[${profile.id}] model discovery failed: ${String((error as Error)?.message ?? error)}`)
            }
          }),
        )
      }

      // `/doubao-refresh-models`, `/codebuddy-refresh-models`: ask the CLI again for models.
      yield* ctx.command
        .transform((draft) => {
          for (const { profile, bridge } of managers) {
            draft.add({
              name: profile.refreshCommand,
              description: `重新从 ${profile.toolLabel} 获取可用模型与推理强度档位`,
              execute: () =>
                Effect.gen(function* () {
                  const changed = yield* Effect.promise(() => bridge.refreshModels(true))
                  publishStatus.get(profile.id)?.()
                  yield* Effect.logInfo(`[cli-bridge] ${profile.id} models refreshed by command (changed=${changed})`)
                }).pipe(
                  Effect.catch((error) =>
                    Effect.logWarning(
                      `[cli-bridge] ${profile.id} model refresh failed: ${String((error as Error)?.message ?? error)}`,
                    ),
                  ),
                ),
            })
          }
        })
        .pipe(Effect.asVoid)

      // Stop / failure / session lifecycle: cancel or release the CLI process.
      yield* Effect.forkScoped(
        ctx.event
          .subscribe({
            types: ["session.deleted", "session.moved", "session.execution.interrupted", "session.execution.failed"],
          })
          .pipe(
            Stream.runForEach((event: any) => {
              const sessionID = event?.data?.sessionID
              if (typeof sessionID !== "string" || sessionID.length === 0) return Effect.void
              if (event.type === "session.deleted") {
                return Effect.promise(async () => {
                  await Promise.all(managers.map(({ bridge }) => bridge.stopSession(sessionID, "session deleted")))
                })
              }
              if (event.type === "session.moved") {
                return Effect.promise(async () => {
                  await Promise.all(managers.map(({ bridge }) => bridge.handleMoved(sessionID)))
                })
              }
              return Effect.sync(() => {
                for (const { bridge } of managers) bridge.cancel(sessionID, event.type)
              })
            }),
            Effect.catch(() => Effect.void),
          ),
      )

      yield* Effect.logInfo("OpenChamber CLI Bridge loaded", {
        directory: ctx.location.directory,
        providers: managers.map(({ profile, bridge, runtime }) => ({
          id: profile.id,
          script: runtime?.script,
          models: bridge.models.length,
        })),
        generation,
      })
    }).pipe(Effect.orDie),
})
