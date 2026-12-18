// kilocode_change - new file
import type { BatchInfo } from "@/kilocode/openrouter/batch"

export type CancelFrame = {
  /** Non-200 status for POST /cancel. */
  status?: number
  /** Custom 200 response body for POST /cancel (merged with the batch id). */
  body?: Record<string, unknown> | string
  /** Simulate a thrown fetch error on POST /cancel. */
  error?: string
  /** When false, POST /cancel returns in_progress and leaves the timeline running. */
  settle?: boolean
  delayMs?: number
}

export type Timeline = {
  statuses: Array<Omit<BatchInfo, "id"> & { delayMs?: number }>
  /** Poll frames per batch POST (default 1). When a turn issues multiple POSTs, set this so each POST advances the timeline. */
  stagesPerBatch?: number
  cancel?: CancelFrame
}

export function createBatchFetch(timeline: Timeline) {
  const posts: unknown[] = []
  const cancels: string[] = []
  // Legacy alias kept so existing tests that asserted on `deletes` still observe cancel calls.
  const deletes = cancels
  const polls = new Map<string, number>()
  const order = new Map<string, number>()
  const cancelled = new Set<string>()
  const requests: Array<{ method: string; url: string }> = []
  let id = 0
  let created = 0

  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString()
    const method = init?.method ?? "GET"
    requests.push({ method, url })
    if (url.endsWith("/v1/batches") && method === "POST") {
      posts.push(JSON.parse(String(init?.body)))
      id++
      const batchId = `batch_mock_${id}`
      polls.set(batchId, 0)
      order.set(batchId, created)
      created += 1
      return new Response(JSON.stringify({ id: batchId, status: "validating" }), { status: 202 })
    }
    const cancelMatch = method === "POST" ? url.match(/\/v1\/batches\/([^/]+)\/cancel$/) : null
    if (cancelMatch?.[1]) {
      const batchId = cancelMatch[1]!
      cancels.push(batchId)
      const frame = timeline.cancel
      if (frame?.delayMs) await new Promise((r) => setTimeout(r, frame.delayMs))
      if (frame?.error) throw new TypeError(frame.error)
      if (frame?.status && frame.status !== 200) {
        const raw = frame.body === undefined ? { error: { message: `cancel failed (${frame.status})` } } : frame.body
        return new Response(typeof raw === "string" ? raw : JSON.stringify(raw), { status: frame.status })
      }
      if (frame?.body !== undefined) {
        const raw = typeof frame.body === "string" ? frame.body : JSON.stringify({ id: batchId, ...frame.body })
        return new Response(raw, { status: frame.status ?? 200 })
      }
      if (frame?.settle === false) {
        return new Response(JSON.stringify({ id: batchId, status: "in_progress", results: null }), { status: 200 })
      }
      cancelled.add(batchId)
      return new Response(JSON.stringify({ id: batchId, status: "cancelled", results: null }), { status: 200 })
    }
    const match = url.match(/\/v1\/batches\/([^/]+)$/)
    if (match && method === "DELETE") {
      cancels.push(match[1]!)
      cancelled.add(match[1]!)
      return new Response(JSON.stringify({ id: match[1], status: "cancelled" }), { status: 200 })
    }
    if (match?.[1]) {
      const batchId = match[1]!
      if (cancelled.has(batchId)) {
        return new Response(JSON.stringify({ id: batchId, status: "cancelled", results: null }), { status: 200 })
      }
      const step = polls.get(batchId) ?? 0
      polls.set(batchId, step + 1)
      const batch = order.get(batchId) ?? 0
      const stride = timeline.stagesPerBatch ?? 1
      const index = stride > 1 ? batch * stride + step : step
      const frame = timeline.statuses[Math.min(index, timeline.statuses.length - 1)]!
      if (frame.delayMs) await new Promise((r) => setTimeout(r, frame.delayMs))
      return new Response(JSON.stringify({ id: batchId, ...frame }), { status: 200 })
    }
    return new Response("not found", { status: 404 })
  }) as typeof globalThis.fetch

  return { fetch, posts, deletes, cancels, polls, requests }
}
