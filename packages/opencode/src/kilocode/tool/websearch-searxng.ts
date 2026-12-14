// kilocode_change - new file
import { Duration, Effect, Schema } from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"

export const MAX_RESULTS = 10
export const NO_RESULTS = "No search results found. Please try a different query."

export type SearxngParams = {
  query: string
  numResults?: number
  type?: string
}

const Result = Schema.Struct({
  title: Schema.optional(Schema.String),
  url: Schema.String,
  content: Schema.optional(Schema.String),
  engine: Schema.optional(Schema.String),
})

const Payload = Schema.Struct({
  results: Schema.Array(Result),
})

const decode = Schema.decodeUnknownOption(Payload)

export const URL_ERROR = "SearXNG URL must be an absolute http(s) URL, for example http://localhost:8080"

/** Trim and validate the configured instance URL. Throws a clear error when it is unusable. */
export function parseSearxngUrl(value: string | undefined): URL {
  const raw = value?.trim()
  if (!raw) throw new Error(URL_ERROR)

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(URL_ERROR)
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(URL_ERROR)
  return url
}

/** True when the SearXNG provider is enabled and has a usable URL. */
export function isSearxngConfigured(config: { enabled?: boolean; url?: string } | undefined) {
  if (config?.enabled !== true) return false
  try {
    parseSearxngUrl(config.url)
    return true
  } catch {
    return false
  }
}

/** Accept either the instance base URL or a URL that already points at `/search`. */
export const endpoint = (url: string) => {
  const parsed = parseSearxngUrl(url)
  parsed.search = ""
  parsed.hash = ""
  const base = parsed.toString().replace(/\/+$/, "")
  return base.endsWith("/search") ? base : `${base}/search`
}

/**
 * Failure layer reported by the connection probe. Ordered from the earliest check to the last,
 * so a test result names the part of the pipeline that failed.
 */
export type ProbeLayer = "url" | "network" | "tls" | "auth" | "http" | "non-json" | "shape" | "timeout" | "internal"

export type ProbeResult = {
  ok: boolean
  layer?: ProbeLayer
  status?: number
  results?: number
  durationMs?: number
  topTitle?: string
  detail?: string
}

type Failure = {
  layer: ProbeLayer
  status?: number
  detail?: string
}

type Outcome = { ok: true; data: Schema.Schema.Type<typeof Payload> } | { ok: false; failure: Failure }

const DETAIL_LIMIT = 500
const CREDENTIALS = /\/\/[^/@\s]+@/g

/** Remove the configured API key from response-derived text. */
function redact(text: string, apiKey?: string): string {
  if (!apiKey) return text
  const escaped = apiKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return text
    .replace(new RegExp(`Bearer\\s+${escaped}`, "gi"), "Bearer ***")
    .split(apiKey)
    .join("***")
}

/**
 * Keep a short, credential-free excerpt for the "Show details" disclosure. Response bodies and
 * transport messages can embed a URL with a userinfo section, so strip that before truncating.
 * Also redact the configured API key in case a proxy or upstream echoes it back.
 */
export function sanitize(text: string, apiKey?: string): string {
  return redact(text, apiKey).replace(CREDENTIALS, "//").slice(0, DETAIL_LIMIT)
}

const format = (data: Schema.Schema.Type<typeof Payload>, limit: number, apiKey?: string) => {
  if (data.results.length === 0) return NO_RESULTS
  const text = data.results
    .slice(0, limit)
    .map((item, index) => {
      const head = `[${index + 1}] ${item.title ?? item.url}\n${item.url}`
      return item.content ? `${head}\n${item.content}` : head
    })
    .join("\n\n")
  return redact(text, apiKey)
}

const TIMEOUT = Symbol("SearXNG request timed out")

const target = (url: string, query: string) => {
  const parsed = new URL(endpoint(url))
  parsed.searchParams.set("q", query)
  parsed.searchParams.set("format", "json")
  return parsed
}

/** Collect messages and codes from an error and its nested causes without exposing a stack. */
function reasonText(value: unknown, depth = 0): string {
  if (depth > 3 || value == null) return ""
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code
    return `${value.message} ${typeof code === "string" ? code : ""} ${reasonText((value as { cause?: unknown }).cause, depth + 1)}`
  }
  return String(value)
}

const TLS_CODES = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
])

function reasonCodes(value: unknown, depth = 0): string[] {
  if (depth > 3 || value == null) return []
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code
    return [
      ...(typeof code === "string" ? [code] : []),
      ...reasonCodes((value as { cause?: unknown }).cause, depth + 1),
    ]
  }
  return []
}

/** Best-effort classification of transport errors; TLS failures surface as certificate codes/messages. */
function transport(error: HttpClientError.HttpClientError, apiKey: string | undefined): Failure {
  if (error.reason._tag !== "TransportError") {
    return { layer: "internal", detail: sanitize(error.message, apiKey) }
  }
  const codes = reasonCodes(error.reason.cause)
  const codeSaysTls = codes.some((code) => TLS_CODES.has(code) || code.startsWith("ERR_SSL_"))
  const text = [error.reason.description ?? "", reasonText(error.reason.cause)].join(" ")
  const messageSaysTls = /certificate|self-signed|self signed|tls|ssl|CERT_|UNABLE_TO_VERIFY|ERR_TLS/i.test(text)
  return { layer: codeSaysTls || messageSaysTls ? "tls" : "network", detail: sanitize(error.message, apiKey) }
}

function read(response: HttpClientResponse.HttpClientResponse, apiKey: string | undefined) {
  return Effect.gen(function* () {
    const body = yield* response.text.pipe(Effect.result)
    if (body._tag === "Failure") return { ok: false, failure: transport(body.failure, apiKey) } as Outcome

    const text = body.success
    if (response.status < 200 || response.status >= 300) {
      // A 403 without a key is usually the instance refusing the JSON format, so guide there.
      const auth = response.status === 401 || (Boolean(apiKey) && response.status === 403)
      const layer: ProbeLayer = auth ? "auth" : response.status === 403 ? "non-json" : "http"
      return { ok: false, failure: { layer, status: response.status, detail: sanitize(text, apiKey) } } as Outcome
    }

    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      // HTML/login pages usually start with a tag; anything else that fails to parse is a broken payload.
      const html = !text.trim() || /^\s*</.test(text)
      return { ok: false, failure: { layer: html ? "non-json" : "shape", detail: sanitize(text, apiKey) } } as Outcome
    }

    const parsed = decode(data)
    if (parsed._tag === "None")
      return { ok: false, failure: { layer: "shape", detail: sanitize(text, apiKey) } } as Outcome
    return { ok: true, data: parsed.value } as Outcome
  })
}

/**
 * The shared request path used by both the `websearch` tool and the connection test. It never
 * throws for an expected failure; callers decide whether to fail the tool or return a result.
 */
const request = (
  http: HttpClient.HttpClient,
  url: string,
  params: SearxngParams,
  apiKey: string | undefined,
): Effect.Effect<Outcome> =>
  Effect.gen(function* () {
    const checked = yield* Effect.try({
      try: () => target(url, params.query),
      catch: () => ({ layer: "url" as const, detail: URL_ERROR }),
    }).pipe(Effect.result)
    if (checked._tag === "Failure") return { ok: false, failure: checked.failure } as Outcome

    const req = HttpClientRequest.get(checked.success.toString()).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeaders(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    )

    // The budget covers both the response headers and the body. A server that sends headers
    // and then stalls must still produce the timeout layer instead of hanging forever.
    const attempt = yield* Effect.gen(function* () {
      const response = yield* http.execute(req)
      return yield* read(response, apiKey)
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(25),
        orElse: () => Effect.succeed(TIMEOUT),
      }),
      Effect.result,
    )
    if (attempt._tag === "Failure") return { ok: false, failure: transport(attempt.failure, apiKey) } as Outcome
    if (attempt.success === TIMEOUT) return { ok: false, failure: { layer: "timeout" } } as Outcome

    return attempt.success
  })

/** Translate a probe failure into a short, layer-specific error. Never expose the raw transport error. */
function toolError(failure: Failure): Error {
  const suffix = failure.status === undefined ? "" : ` (${failure.status})`
  if (failure.layer === "url") return new Error(URL_ERROR)
  if (failure.layer === "timeout") return new Error("SearXNG request timed out")
  if (failure.layer === "auth")
    return new Error(`SearXNG rejected the request${suffix}. Check the API key/token configured in Settings.`)
  if (failure.layer === "non-json")
    return new Error("SearXNG returned a non-JSON response; enable json in search.formats in settings.yml.")
  if (failure.layer === "shape")
    return new Error(
      "SearXNG returned an unexpected JSON shape; verify the instance's JSON API output and search.formats.",
    )
  if (failure.layer === "http")
    return new Error(`SearXNG request failed${suffix}. Check the URL and the instance logs.`)
  if (failure.layer === "tls")
    return new Error("Could not establish a secure connection to SearXNG. Check the instance's TLS certificate.")
  if (failure.layer === "network")
    return new Error("Could not reach the SearXNG instance. Check the URL and make sure it is running.")
  return new Error("SearXNG request failed. Check the URL and the instance logs.")
}

export const call = Effect.fn("WebSearchSearxng.call")(function* (
  http: HttpClient.HttpClient,
  url: string,
  params: SearxngParams,
  apiKey: string | undefined,
) {
  const outcome = yield* request(http, url, params, apiKey)
  if (!outcome.ok) return yield* Effect.die(toolError(outcome.failure))
  return format(outcome.data, Math.min(params.numResults || 8, MAX_RESULTS), apiKey)
})

/**
 * Probe the configured instance without saving anything. Uses the exact transport, query, result
 * cap, authentication, timeout, and validation the `websearch` tool uses.
 */
export const probe = Effect.fn("WebSearchSearxng.probe")(function* (
  http: HttpClient.HttpClient,
  url: string,
  apiKey: string | undefined,
) {
  const started = performance.now()
  const outcome = yield* request(http, url, { query: "hello world" }, apiKey)
  const durationMs = Math.round(performance.now() - started)

  if (!outcome.ok) {
    const failure: ProbeResult = {
      ok: false,
      layer: outcome.failure.layer,
      ...(outcome.failure.status === undefined ? {} : { status: outcome.failure.status }),
      ...(outcome.failure.detail === undefined ? {} : { detail: outcome.failure.detail }),
      durationMs,
    }
    return failure
  }

  const title = outcome.data.results[0]?.title
  const topTitle = title ? redact(title, apiKey).slice(0, DETAIL_LIMIT) : undefined
  const result: ProbeResult = {
    ok: true,
    results: Math.min(outcome.data.results.length, MAX_RESULTS),
    durationMs,
    ...(topTitle ? { topTitle } : {}),
  }
  return result
})
