// kilocode_change - new file
import { Config } from "@/config/config"
import { Auth } from "@/auth"
import { ModelCache } from "./model-cache"
import * as Core from "@opencode-ai/core/models-dev"
import { Context, Effect, Layer } from "effect"
import { AI_SDK_PROVIDERS, PROMPTS } from "@kilocode/kilo-gateway"
import { overlay } from "@/kilocode/anaconda-desktop/provider"
import { overlayOpenRouterModels } from "@/kilocode/openrouter/catalog" // kilocode_change
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import * as UtsGateway from "@/kilocode/provider/uts-gateway"

export const Model = Core.Model
export type Model = Core.Model
export const Provider = Core.Provider
export type Provider = Core.Provider
export const CatalogModelStatus = Core.CatalogModelStatus
export type CatalogModelStatus = Core.CatalogModelStatus

export type Member =
  | { status: "personal" }
  | { status: "unavailable"; message?: string }
  | { status: "member"; scope: string; stamp: string; models: Provider["models"] }
  | UtsGateway.ManagedCatalog

export interface Interface extends Core.Interface {
  readonly get: (scoped?: Member) => ReturnType<Core.Interface["get"]>
  readonly member: () => Effect.Effect<Member> // kilocode_change
  readonly getFailure: ModelCache.Interface["getFailure"]
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ModelsDev") {}

export const layer: Layer.Layer<Service, never, Core.Service | Config.Service | Auth.Service | ModelCache.Service> =
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const core = yield* Core.Service
      const config = yield* Config.Service
      const auth = yield* Auth.Service
      const cache = yield* ModelCache.Service

      const member = Effect.fn("ModelsDev.member")(function* (): Effect.fn.Return<Member> {
        const cfg = yield* config.get()
        if (
          cfg.disabled_providers?.includes("kilo") ||
          (cfg.enabled_providers && !cfg.enabled_providers.includes("kilo"))
        )
          return { status: "unavailable" }
        return (yield* Effect.promise(() => UtsGateway.readCatalog())) ?? { status: "unavailable" }
      })

      const get = Effect.fn("ModelsDev.get")(function* (known?: Member) {
        const providers = overlay(yield* core.get())
        delete providers.kilo

        const cfg = yield* config.get()
        const disabled = new Set(cfg.disabled_providers ?? [])
        const enabled = cfg.enabled_providers ? new Set(cfg.enabled_providers) : undefined
        const allowed = (!enabled || enabled.has("kilo")) && !disabled.has("kilo")
        const apt = cfg.provider?.apertis?.options
        const aptURL = apt?.baseURL ?? "https://api.apertis.ai/v1"
        const aptOpts = apt?.baseURL ? { baseURL: apt.baseURL } : {}

        const addApertis = Effect.fnUntraced(function* () {
          if (providers.apertis) return
          const models = yield* cache.fetch("apertis", aptOpts).pipe(Effect.catch(() => Effect.succeed({})))
          providers.apertis = {
            id: "apertis",
            name: "Apertis",
            env: ["APERTIS_API_KEY"],
            api: aptURL,
            npm: "@ai-sdk/openai-compatible",
            models,
          }
          if (Object.keys(models).length === 0)
            yield* cache.refresh("apertis", aptOpts).pipe(Effect.ignore, Effect.forkDetach)
        })

        const addOpenRouter = Effect.fnUntraced(function* () {
          if (!providers.openrouter) return
          const info = yield* auth.get("openrouter").pipe(Effect.catch(() => Effect.succeed(undefined)))
          const key =
            cfg.provider?.openrouter?.options?.apiKey ??
            (info?.type === "api" ? info.key : undefined) ??
            process.env.OPENROUTER_API_KEY
          if (!key) return
          const base = providers.openrouter.models
          const live = yield* cache.fetch("openrouter", { apiKey: key }).pipe(Effect.catch(() => Effect.succeed({})))
          if (Object.keys(live).length > 0) {
            providers.openrouter = {
              ...providers.openrouter,
              models: overlayOpenRouterModels(base, live),
            }
          } else yield* cache.refresh("openrouter", { apiKey: key }).pipe(Effect.ignore, Effect.forkDetach)
        })

        if (!allowed) {
          yield* addApertis()
          yield* addOpenRouter()
          return providers
        }

        const scoped = known ?? (yield* member())
        if (scoped.status === "managed")
          providers.kilo = {
            id: "kilo",
            name: "Kilo Gateway",
            env: [],
            api: UtsGateway.gatewayBase(),
            npm: "@kilocode/kilo-gateway",
            models: scoped.models,
          }
        yield* addApertis()
        yield* addOpenRouter()
        return providers
      })

      return Service.of({ get, member, refresh: core.refresh, getFailure: cache.getFailure })
    }),
  )

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() => AppNodeBuilder.build(node)) // kilocode_change - build from the LayerNode graph

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [Core.node, Config.node, Auth.node, ModelCache.node],
})

export { AI_SDK_PROVIDERS, PROMPTS }
export * as ModelsDev from "./models"
