/**
 * Fetch available models from an OpenAI-compatible /models endpoint.
 * Runs in the extension host — no CLI backend dependency.
 *
 * Optionally probes the llama.cpp `/props` endpoint (best-effort) for
 * context/tool hints. A failed or malformed /props response never fails the
 * models fetch.
 */

type Options = {
  baseURL: string
  apiKey?: string
  headers?: Record<string, string>
}

type ModelEntry = {
  id: string
  name: string
}

/** Best-effort hints parsed from a llama.cpp `/props` response. Fields are absent when the server did not report them. */
export type Hints = {
  context?: number
  tools?: boolean
}

const INVALID = "Base URL must start with http:// or https:// and contain no credentials, query, or fragment"

export class FetchModelsError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message)
    this.name = "FetchModelsError"
  }

  get auth() {
    return this.status === 401 || this.status === 403
  }
}

function url(value: string) {
  const trimmed = value.trim()
  if (!URL.canParse(trimmed)) return
  const parsed = new URL(trimmed)
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    return
  }
  return parsed
}

function headers(opts: Options) {
  const base: Record<string, string> = {
    "Content-Type": "application/json",
    ...opts.headers,
  }
  if (opts.apiKey) base["Authorization"] = `Bearer ${opts.apiKey}`
  return base
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function size(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return
  const found = Math.floor(value)
  if (found < 1 || found > 2_147_483_647) return
  return found
}

/**
 * Parse context/tool hints from a llama.cpp `/props` payload. Field names vary
 * across llama.cpp versions, so this is deliberately best-effort: anything
 * unrecognised yields undefined hints rather than an error.
 */
export function parseProps(raw: unknown): Hints | undefined {
  const props = record(raw)
  if (!props) return

  const gen = record(props.default_generation_settings)
  const context = size(gen?.n_ctx) ?? size(props.n_ctx) ?? size(props.context_size)

  const caps = record(props.chat_template_caps)
  const flags = [caps?.supports_tools, caps?.supports_tool_calls, caps?.supportsToolCalls].filter(
    (item): item is boolean => typeof item === "boolean",
  )
  const tools = flags.length === 0 ? undefined : flags.includes(true)

  if (context === undefined && tools === undefined) return
  return {
    ...(context !== undefined ? { context } : {}),
    ...(tools !== undefined ? { tools } : {}),
  }
}

/** GET {baseURL}/props with the trailing `/v1` segment stripped. Returns undefined on any failure. */
export async function fetchProps(opts: Options): Promise<Hints | undefined> {
  if (!url(opts.baseURL)) return
  const root = opts.baseURL.trim().replace(/\/+$/, "").replace(/\/v1$/, "")
  const response = await fetch(root + "/props", {
    method: "GET",
    headers: headers(opts),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined)
  if (!response?.ok) return
  return parseProps(await response.json().catch(() => undefined))
}

export async function fetchOpenAIModels(opts: Options): Promise<ModelEntry[]> {
  if (!url(opts.baseURL)) throw new FetchModelsError(INVALID)
  const target = opts.baseURL.trim().replace(/\/+$/, "") + "/models"

  const response = await fetch(target, {
    method: "GET",
    headers: headers(opts),
    signal: AbortSignal.timeout(15_000),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => "")
    throw new FetchModelsError(`HTTP ${response.status}: ${text.slice(0, 200)}`, response.status)
  }

  const body = (await response.json()) as { data?: Array<{ id?: string; name?: string }> }
  const items = body?.data
  if (!Array.isArray(items)) return []

  const seen = new Set<string>()
  const result: ModelEntry[] = []
  for (const item of items) {
    const id = typeof item.id === "string" ? item.id.trim() : ""
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push({ id, name: typeof item.name === "string" ? item.name.trim() : id })
  }
  result.sort((a, b) => a.id.localeCompare(b.id))
  return result
}

/**
 * Fetch models, optionally alongside best-effort `/props` hints (llama.cpp
 * setup only — pass `props: true`). The /props probe runs in parallel and its
 * failure never fails the models fetch.
 */
export async function fetchModels(
  opts: Options & { props?: boolean },
): Promise<{ models: ModelEntry[]; props?: Hints }> {
  if (!opts.props) return { models: await fetchOpenAIModels(opts) }
  const [models, props] = await Promise.allSettled([fetchOpenAIModels(opts), fetchProps(opts)])
  if (models.status === "rejected") throw models.reason
  return {
    models: models.value,
    props: props.status === "fulfilled" ? props.value : undefined,
  }
}
