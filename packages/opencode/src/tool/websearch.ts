import { Effect, Option, Schema } from "effect" // kilocode_change - Option added for kilo-exa transport dispatch
import { HttpClient } from "effect/unstable/http"
import * as Tool from "./tool"
import * as McpWebSearch from "./mcp-websearch"
import * as KiloExa from "@/kilocode/tool/websearch-kilo-exa" // kilocode_change - Kilo-REST Exa transport
import * as KiloSearxng from "@/kilocode/tool/websearch-searxng" // kilocode_change - self-hosted SearXNG transport
import { Config } from "@/config/config" // kilocode_change - read the SearXNG provider config
import DESCRIPTION from "./websearch.txt"
import { checksum } from "@opencode-ai/core/util/encode"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Auth } from "@/auth" // kilocode_change - source Kilo bearer for Kilo-REST transport
import { Env } from "@/env" // kilocode_change - config via Env.Service instead of process.env reads

const MAX_RESULTS = 10 // kilocode_change - cap numResults across all transports

export const Parameters = Schema.Struct({
  query: Schema.String.annotate({ description: "Websearch query" }),
  numResults: Schema.optional(Schema.Number).annotate({
    description: "Number of search results to return (default: 8, maximum: 10)", // kilocode_change - note MAX_RESULTS cap
  }),
  livecrawl: Schema.optional(Schema.Literals(["fallback", "preferred"])).annotate({
    description:
      "Live crawl mode - 'fallback': use live crawling as backup if cached content unavailable, 'preferred': prioritize live crawling (default: 'fallback')",
  }),
  type: Schema.optional(Schema.Literals(["auto", "fast", "deep"])).annotate({
    description: "Search type - 'auto': balanced search (default), 'fast': quick results, 'deep': comprehensive search",
  }),
  contextMaxCharacters: Schema.optional(Schema.Number).annotate({
    description: "Maximum characters for context string optimized for LLMs (default: 10000)",
  }),
})

const WebSearchProviderSchema = Schema.Literals(["exa", "parallel", "kilo-exa", "searxng"]) // kilocode_change - kilo-exa/searxng overrides
export type WebSearchProvider = Schema.Schema.Type<typeof WebSearchProviderSchema>

// kilocode_change start - signature reflowed by the added override parameter (KILO_WEBSEARCH_PROVIDER resolved via Env.Service by the caller)
export function selectWebSearchProvider(
  sessionID: string,
  flags = { exa: false, parallel: false },
  override?: string,
  searxng?: { enabled?: boolean; url?: string },
): WebSearchProvider {
  // kilocode_change end
  if (
    override === "exa" ||
    override === "parallel" ||
    override === "kilo-exa" ||
    override === "searxng" // kilocode_change - self-hosted SearXNG override
  ) {
    return override
  }
  if (KiloSearxng.isSearxngConfigured(searxng)) return "searxng" // kilocode_change - an enabled instance takes precedence
  if (flags.parallel) return "parallel"
  if (flags.exa) return "exa"

  return Number.parseInt(checksum(sessionID) ?? "0", 36) % 2 === 0 ? "exa" : "parallel"
}

export function webSearchProviderLabel(provider: unknown) {
  if (provider === "parallel") return "Parallel Web Search"
  if (provider === "exa" || provider === "kilo-exa") return "Exa Web Search" // kilocode_change - kilo-exa shares label
  if (provider === "searxng") return "SearXNG Search" // kilocode_change
  return "Web Search"
}

export function webSearchModelName(extra: Tool.Context["extra"]) {
  const model = extra?.model
  if (!model || typeof model !== "object") return undefined
  const api = "api" in model && model.api && typeof model.api === "object" ? model.api : undefined
  const apiID = api && "id" in api && typeof api.id === "string" ? api.id : undefined
  const id = "id" in model && typeof model.id === "string" ? model.id : undefined
  return (apiID ?? id)?.slice(0, 100)
}

// kilocode_change start - API keys are resolved via Env.Service in the tool and passed down
function parallelAuthHeaders(apiKey: string | undefined) {
  const headers = { "User-Agent": `opencode/${InstallationVersion}` }
  if (!apiKey) return headers
  return { ...headers, Authorization: `Bearer ${apiKey}` }
}
// kilocode_change end

function callProvider(
  http: HttpClient.HttpClient,
  provider: WebSearchProvider,
  params: Schema.Schema.Type<typeof Parameters>,
  ctx: Tool.Context,
  keys: { exa: string | undefined; parallel: string | undefined }, // kilocode_change
) {
  if (provider === "parallel") {
    return McpWebSearch.call(
      http,
      McpWebSearch.PARALLEL_URL,
      "web_search",
      McpWebSearch.ParallelSearchArgs,
      {
        objective: params.query,
        search_queries: [params.query],
        session_id: ctx.sessionID,
        model_name: webSearchModelName(ctx.extra),
      },
      "25 seconds",
      parallelAuthHeaders(keys.parallel), // kilocode_change
    )
  }

  return McpWebSearch.call(
    http,
    McpWebSearch.exaUrl(keys.exa), // kilocode_change
    "web_search_exa",
    McpWebSearch.SearchArgs,
    {
      query: params.query,
      type: params.type || "auto",
      numResults: Math.min(params.numResults || 8, MAX_RESULTS), // kilocode_change - cap at MAX_RESULTS
      livecrawl: params.livecrawl || "fallback",
      contextMaxCharacters: params.contextMaxCharacters,
    },
    "25 seconds",
  )
}

export const WebSearchTool = Tool.define(
  "websearch",
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const flags = yield* RuntimeFlags.Service
    const authSvc = yield* Auth.Service // kilocode_change - source Kilo bearer for Kilo-REST transport
    const env = yield* Env.Service // kilocode_change - config via Env.Service instead of process.env reads
    const config = yield* Config.Service // kilocode_change - SearXNG instance configuration

    return {
      get description() {
        return DESCRIPTION.replace("{{year}}", new Date().getFullYear().toString())
      },
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          // kilocode_change start - config via Env.Service instead of process.env reads
          const [override, exaKey, parallelKey] = yield* Effect.all([
            env.get("KILO_WEBSEARCH_PROVIDER"),
            env.get("EXA_API_KEY"),
            env.get("PARALLEL_API_KEY"),
          ])
          const cfg = yield* config.get() // kilocode_change - read the user's SearXNG settings
          const searxng = cfg.searxng // kilocode_change
          const provider = selectWebSearchProvider(
            ctx.sessionID,
            {
              exa: flags.enableExa,
              parallel: flags.enableParallel,
            },
            override,
            searxng, // kilocode_change
          )
          // kilocode_change end
          const title = webSearchProviderLabel(provider)
          // kilocode_change start - Kilo-REST Exa transport
          // Precedence:
          //   provider="kilo-exa"          -> kilo-rest  (auth required)
          //   provider="exa" + EXA_API_KEY -> mcp-exa-byok     (BYOK wins)
          //   provider="exa" + Kilo auth   -> kilo-rest        (new default for authed users)
          //   provider="exa" + no auth     -> mcp-exa-unauth   (preserves current fallback)
          //   provider="parallel"          -> mcp-parallel     (unchanged)
          const kiloToken = yield* Effect.gen(function* () {
            if (provider !== "exa" && provider !== "kilo-exa") return undefined as string | undefined
            const info = yield* authSvc.get("kilo")
            if (!info) return undefined as string | undefined
            if (info.type === "api") return info.key
            if (info.type === "oauth") return info.access
            return undefined as string | undefined
          })
          const transport = (() => {
            if (provider === "searxng") return "searxng" // kilocode_change - self-hosted SearXNG
            if (provider === "kilo-exa") return "kilo-rest"
            if (provider === "parallel") return "mcp-parallel"
            if (provider === "exa" && exaKey) return "mcp-exa-byok"
            if (provider === "exa" && kiloToken) return "kilo-rest"
            return "mcp-exa-unauth"
          })()
          // kilocode_change end
          // kilocode_change start - add transport to metadata
          yield* ctx.metadata({
            title: `${title} "${params.query}"`,
            metadata: { provider, transport },
          })
          // kilocode_change end

          yield* ctx.ask({
            permission: "websearch",
            patterns: [params.query],
            always: ["*"],
            metadata: {
              query: params.query,
              numResults: params.numResults,
              livecrawl: params.livecrawl,
              type: params.type,
              contextMaxCharacters: params.contextMaxCharacters,
              provider,
            },
          })

          // kilocode_change start - dispatch SearXNG and Kilo-REST transports
          const result = yield* (() => {
            if (transport === "searxng") {
              if (!searxng?.url) return Effect.die(new Error("SearXNG is selected but no instance URL is configured."))
              return KiloSearxng.call(
                http,
                searxng.url,
                {
                  query: params.query,
                  type: params.type,
                  numResults: params.numResults,
                },
                searxng.api_key,
              )
            }
            if (transport === "kilo-rest") {
              if (!kiloToken)
                return Effect.die(
                  new Error("KILO_WEBSEARCH_PROVIDER=kilo-exa requires Kilo auth; run `kilo auth login`"),
                )
              return KiloExa.callKiloExa(
                http,
                {
                  query: params.query,
                  type: params.type,
                  numResults: params.numResults,
                },
                kiloToken,
              )
            }
            return callProvider(http, provider, params, ctx, { exa: exaKey, parallel: parallelKey }) // kilocode_change
          })()
          // kilocode_change end

          return {
            output: result ?? "No search results found. Please try a different query.",
            title: `${title}: ${params.query}`,
            metadata: { provider, transport }, // kilocode_change - add transport
          }
        }).pipe(Effect.orDie),
    }
  }),
)
