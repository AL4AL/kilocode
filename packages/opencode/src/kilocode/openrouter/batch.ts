// kilocode_change - new file
import * as Log from "@opencode-ai/core/util/log"
import { Schema } from "effect"

const log = Log.create({ service: "openrouter.batch" })

export const BASE = "https://openrouter.ai/api/v1/batches"

const pollMs = () => {
  const raw = process.env.KILO_OPENROUTER_BATCH_POLL_MS
  const n = raw ? Number(raw) : 5_000
  return Number.isFinite(n) && n > 0 ? n : 5_000
}

const fatalHttp = (status: number) => status === 402 || status === 410

export class BatchHttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = "BatchHttpError"
    this.status = status
  }
}

export function isFatalHttpError(error: unknown): error is BatchHttpError {
  return error instanceof BatchHttpError && fatalHttp(error.status)
}

export const BatchStatus = Schema.Literals([
  "validating",
  "in_progress",
  "finalizing",
  "completed",
  "failed",
  "expired",
  "cancelling",
  "cancelled",
] as const)

export type BatchStatus = Schema.Schema.Type<typeof BatchStatus>

export const TERMINAL = new Set<BatchStatus>(["completed", "failed", "expired", "cancelled"])

export type BatchError = { code?: number; message: string }

export type BatchUsage = {
  input?: number
  output?: number
  total?: number
}

export type BatchResultItem = {
  custom_id: string
  response?: { status_code?: number; body?: unknown }
  error?: { message?: string }
}

export type BatchInfo = {
  id: string
  status: BatchStatus
  model?: string
  results?: BatchResultItem[] | null
  error?: BatchError
  usage?: BatchUsage
}

export type CreateInput = {
  endpoint: "/v1/chat/completions"
  model: string
  customId: string
  body: Record<string, unknown>
  provider?: { only?: string[]; allow_fallbacks?: boolean }
  input_url?: string
  callback_url?: string
}

export type FetchLike = typeof fetch

/** OpenRouter quickstart: for `completed`, wait until `results` is present (webhook can race ahead of GET). */
export const resultsReady = (info: BatchInfo) => info.status !== "completed" || info.results != null

export const hasResults = (info: BatchInfo | undefined) => (info?.results?.length ?? 0) > 0

const abortReason = (signal?: AbortSignal) => signal?.reason ?? new DOMException("Aborted", "AbortError")

function aborted(err: unknown) {
  if (!err || typeof err !== "object") return false
  return (err as { name?: unknown }).name === "AbortError"
}

const sleep = (ms: number, signal?: AbortSignal) => {
  if (signal?.aborted) return Promise.reject(abortReason(signal))
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const abort = () => {
    clearTimeout(timer)
    reject(abortReason(signal))
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", abort)
    resolve()
  }, ms)
  signal?.addEventListener("abort", abort, { once: true })
  return promise
}

export function buildCreateBody(input: CreateInput) {
  const out: Record<string, unknown> = {
    endpoint: input.endpoint,
    model: input.model,
  }
  if (input.provider) out.provider = input.provider
  if (input.input_url) out.input_url = input.input_url
  if (input.callback_url) out.callback_url = input.callback_url
  // Metadata must precede requests because JSON.stringify preserves insertion order and OpenRouter can reject requests-first bodies.
  out.requests = [
    {
      custom_id: input.customId,
      body: input.body,
    },
  ]
  return out
}

type Payload = Partial<BatchInfo>

async function parse(res: Response): Promise<Payload | undefined> {
  let raw: string
  try {
    raw = await res.text()
  } catch (err) {
    log.warn("batch response body read failed", { status: res.status, err })
    return undefined
  }
  if (!raw) return undefined
  try {
    const body = JSON.parse(raw) as unknown
    if (!body || typeof body !== "object") {
      log.warn("batch response body was not an object", { status: res.status })
      return undefined
    }
    return body as Payload
  } catch (err) {
    // Never log the raw body: it may contain provider/request details or secrets.
    log.warn("batch response JSON parse failed", { status: res.status, err })
    return undefined
  }
}

export async function create(input: {
  token: string
  payload: CreateInput
  fetch?: FetchLike
  signal?: AbortSignal
}): Promise<BatchInfo> {
  const http = input.fetch ?? fetch
  const res = await http(BASE, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(buildCreateBody(input.payload)),
    signal: input.signal,
  })
  const json = await parse(res)
  if (res.status !== 202) {
    const message = json?.error?.message ?? `OpenRouter batch create failed (${res.status})`
    throw new BatchHttpError(res.status, message)
  }
  if (!json?.id) throw new Error("OpenRouter batch create missing id")
  return { ...json, id: json.id } as BatchInfo
}

type BatchRead = {
  status: number
  info?: BatchInfo
  message: string
}

async function read(input: { token: string; id: string; fetch?: FetchLike; signal?: AbortSignal }): Promise<BatchRead> {
  const http = input.fetch ?? fetch
  const res = await http(`${BASE}/${encodeURIComponent(input.id)}`, {
    headers: { Authorization: `Bearer ${input.token}` },
    signal: input.signal,
  })
  const json = await parse(res)
  const message = json?.error?.message ?? `OpenRouter batch get failed (${res.status})`
  if (!res.ok) return { status: res.status, message }
  if (!json?.id || !json.status) return { status: res.status, message: "OpenRouter batch get returned no batch" }
  return { status: res.status, info: json as BatchInfo, message }
}

export async function get(input: {
  token: string
  id: string
  fetch?: FetchLike
  signal?: AbortSignal
}): Promise<BatchInfo> {
  const row = await read(input)
  if (row.info) return row.info
  if (row.status >= 400) throw new BatchHttpError(row.status, row.message)
  throw new Error(row.message)
}

/** OpenRouter cancel: POST `/v1/batches/{id}/cancel`. 404 means the batch is already gone. */
export async function cancel(input: {
  token: string
  id: string
  fetch?: FetchLike
  signal?: AbortSignal
}): Promise<BatchInfo | undefined> {
  const http = input.fetch ?? fetch
  const res = await http(`${BASE}/${encodeURIComponent(input.id)}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${input.token}` },
    signal: input.signal,
  })
  if (res.status === 404) return undefined
  const json = await parse(res)
  if (!res.ok) {
    const message = json?.error?.message ?? `OpenRouter batch cancel failed (${res.status})`
    throw new BatchHttpError(res.status, message)
  }
  if (!json?.status) throw new Error("OpenRouter batch cancel returned no batch")
  return { ...json, id: json.id ?? input.id } as BatchInfo
}

type Watch = {
  token: string
  id: string
  signal?: AbortSignal
  fetch?: FetchLike
  onStatus?: (info: BatchInfo) => void
}

async function watch(input: Watch, gone: true): Promise<BatchInfo | undefined>
async function watch(input: Watch, gone?: false): Promise<BatchInfo>
async function watch(input: Watch, gone = false): Promise<BatchInfo | undefined> {
  const interval = pollMs()
  while (true) {
    if (input.signal?.aborted) throw abortReason(input.signal)
    let row: BatchRead
    try {
      row = await read({ token: input.token, id: input.id, fetch: input.fetch, signal: input.signal })
    } catch (err) {
      if (input.signal?.aborted) throw abortReason(input.signal)
      if (aborted(err)) throw err
      await sleep(interval, input.signal)
      continue
    }
    if (row.status === 404) {
      if (gone) return undefined
      await sleep(interval, input.signal)
      continue
    }
    if (fatalHttp(row.status)) throw new BatchHttpError(row.status, row.message)
    if (row.status === 429 || row.status >= 500) {
      const delay = row.status === 429 ? Math.max(interval, 60_000) : interval
      await sleep(delay, input.signal)
      continue
    }
    if (!row.info) {
      if (row.status >= 400) throw new BatchHttpError(row.status, row.message)
      await sleep(interval, input.signal)
      continue
    }
    const info = row.info
    input.onStatus?.(info)
    if (TERMINAL.has(info.status) && resultsReady(info)) return info
    await sleep(interval, input.signal)
  }
}

/**
 * Poll until OpenRouter reports a terminal status (waiting for results on `completed`)
 * or the batch is gone (404). Thrown network errors and transient 429/5xx responses retry;
 * a 404 means the batch is gone and resolves `undefined`.
 */
export function waitUntilGone(input: {
  token: string
  id: string
  signal?: AbortSignal
  fetch?: FetchLike
}): Promise<BatchInfo | undefined> {
  return watch(input, true)
}

export function poll(input: {
  token: string
  id: string
  signal?: AbortSignal
  fetch?: FetchLike
  onStatus?: (info: BatchInfo) => void
}): Promise<BatchInfo> {
  return watch(input, false)
}

export function batchFailureMessage(info: BatchInfo) {
  return info.error?.message ?? `OpenRouter batch ${info.status}`
}
