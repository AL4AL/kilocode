import { describe, expect, test } from "bun:test"
import { buildCreateBody, create, cancel, poll, waitUntilGone, TERMINAL } from "@/kilocode/openrouter/batch"
import { createBatchFetch } from "../../lib/openrouter-batch-server"

type HttpError = { status: number; message: string }

describe("openrouter batch client", () => {
  test("create body field order", () => {
    const body = buildCreateBody({
      endpoint: "/v1/chat/completions",
      model: "anthropic/claude-haiku-5.5",
      customId: "a",
      body: { messages: [], model: "anthropic/claude-haiku-5.5" },
      provider: { only: ["test"] },
      input_url: "https://example.com/input.jsonl",
      callback_url: "https://example.com/callback",
    })
    const keys = Object.keys(body)
    expect(keys).toEqual(["endpoint", "model", "provider", "input_url", "callback_url", "requests"])
    expect(keys.indexOf("requests")).toBeGreaterThan(keys.indexOf("endpoint"))
    expect(keys.indexOf("requests")).toBeGreaterThan(keys.indexOf("model"))
    expect(keys.indexOf("requests")).toBeGreaterThan(keys.indexOf("provider"))
  })

  test("create returns 202 id", async () => {
    const mock = createBatchFetch({
      statuses: [{ status: "completed", results: [] }],
    })
    const info = await create({
      token: "t",
      fetch: mock.fetch,
      payload: {
        endpoint: "/v1/chat/completions",
        model: "m",
        customId: "c1",
        body: { model: "m", messages: [] },
      },
    })
    expect(info.id).toStartWith("batch_mock_")
    expect(mock.posts.length).toBe(1)
  })

  test("cancel calls POST /cancel", async () => {
    const mock = createBatchFetch({ statuses: [{ status: "completed", results: [] }] })
    const created = await create({
      token: "t",
      fetch: mock.fetch,
      payload: {
        endpoint: "/v1/chat/completions",
        model: "m",
        customId: "c1",
        body: { model: "m", messages: [] },
      },
    })
    const info = await cancel({ token: "t", id: created.id, fetch: mock.fetch })
    expect(info?.status).toBe("cancelled")
    expect(mock.cancels).toEqual([created.id])
    expect(mock.requests).toContainEqual({
      method: "POST",
      url: `https://openrouter.ai/api/v1/batches/${created.id}/cancel`,
    })
    expect(mock.requests.some((row) => row.method === "DELETE")).toBe(false)
  })

  test("cancel treats 404 as gone and throws typed HTTP errors", async () => {
    let mode = 404
    const seen: Array<{ method: string; url: string }> = []
    const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      seen.push({ method: init?.method ?? "GET", url })
      if (mode === 404) return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 })
      if (mode === 403) {
        return new Response(JSON.stringify({ error: { message: "cancellation disabled" } }), { status: 403 })
      }
      return new Response(
        JSON.stringify({
          id: "b1",
          status: "completed",
          results: [
            {
              custom_id: "c1",
              response: { status_code: 200, body: { choices: [{ message: { content: "kept" } }] } },
            },
          ],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    expect(await cancel({ token: "t", id: "b1", fetch: http })).toBeUndefined()
    mode = 403
    const mod = await import("@/kilocode/openrouter/batch")
    expect(mod.BatchHttpError).toBeDefined()
    const err = await cancel({ token: "t", id: "b1", fetch: http }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(mod.BatchHttpError)
    expect((err as HttpError).status).toBe(403)
    expect((err as HttpError).message).toBe("cancellation disabled")
    mode = 200
    const info = await cancel({ token: "t", id: "b1", fetch: http })
    expect(info?.status).toBe("completed")
    expect(info?.results?.length).toBe(1)
    expect(seen.every((row) => row.method === "POST" && row.url.endsWith("/v1/batches/b1/cancel"))).toBe(true)
  })

  test("cancel rejects a 200 response without batch status", async () => {
    const http = (async () => new Response("", { status: 200 })) as unknown as typeof fetch
    const err = await cancel({ token: "t", id: "b1", fetch: http }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain("returned no batch")
  })

  test("terminal statuses", () => {
    expect(TERMINAL.has("completed")).toBe(true)
    expect(TERMINAL.has("in_progress")).toBe(false)
  })

  test("poll waits for results on completed", async () => {
    const id = "batch_results_lag"
    let gets = 0
    const prevPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    try {
      const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString()
        if (!url.includes(id)) return new Response("not found", { status: 404 })
        gets++
        if (gets < 2) {
          return new Response(JSON.stringify({ id, status: "completed", results: null }), { status: 200 })
        }
        return new Response(
          JSON.stringify({
            id,
            status: "completed",
            results: [{ custom_id: "c1", response: { status_code: 200, body: {} } }],
          }),
          { status: 200 },
        )
      }) as unknown as typeof fetch
      const done = await poll({ token: "t", id, fetch: http })
      expect(done.results?.length).toBe(1)
      expect(gets).toBe(2)
    } finally {
      if (prevPoll === undefined) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
      else process.env.KILO_OPENROUTER_BATCH_POLL_MS = prevPoll
    }
  })

  test("waitUntilGone after cancel", async () => {
    const mock = createBatchFetch({
      statuses: [{ status: "in_progress", results: null }],
    })
    const prevPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    try {
      const created = await create({
        token: "t",
        fetch: mock.fetch,
        payload: {
          endpoint: "/v1/chat/completions",
          model: "m",
          customId: "c1",
          body: { model: "m", messages: [] },
        },
      })
      await cancel({ token: "t", id: created.id, fetch: mock.fetch })
      await waitUntilGone({ token: "t", id: created.id, fetch: mock.fetch })
      expect(mock.cancels).toEqual([created.id])
    } finally {
      if (prevPoll === undefined) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
      else process.env.KILO_OPENROUTER_BATCH_POLL_MS = prevPoll
    }
  })

  test("waitUntilGone retries thrown network errors and treats 404 as gone", async () => {
    const id = "batch_wait_net"
    const prevPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    let gets = 0
    try {
      const http = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString()
        if (!url.endsWith(`/${id}`)) return new Response("not found", { status: 404 })
        gets++
        if (gets === 1) throw new TypeError("network down")
        if (gets === 2)
          return new Response(JSON.stringify({ id, status: "in_progress", results: null }), { status: 200 })
        return new Response(JSON.stringify({ id, status: "cancelled", results: null }), { status: 200 })
      }) as unknown as typeof fetch
      const info = await waitUntilGone({ token: "t", id, fetch: http })
      expect(info?.status).toBe("cancelled")
      expect(gets).toBe(3)

      const gone = (async () =>
        new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 })) as unknown as typeof fetch
      expect(await waitUntilGone({ token: "t", id, fetch: gone })).toBeUndefined()
    } finally {
      if (prevPoll === undefined) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
      else process.env.KILO_OPENROUTER_BATCH_POLL_MS = prevPoll
    }
  })

  test("poll retries thrown network errors", async () => {
    const id = "batch_poll_net"
    const prevPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    let gets = 0
    try {
      const http = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString()
        if (!url.endsWith(`/${id}`)) return new Response("not found", { status: 404 })
        gets++
        if (gets < 3) throw new TypeError("fetch failed")
        return new Response(
          JSON.stringify({
            id,
            status: "completed",
            results: [
              {
                custom_id: "c1",
                response: { status_code: 200, body: { choices: [{ message: { content: "ok" } }] } },
              },
            ],
          }),
          { status: 200 },
        )
      }) as unknown as typeof fetch
      const done = await poll({ token: "t", id, fetch: http })
      expect(done.status).toBe("completed")
      expect(gets).toBe(3)
    } finally {
      if (prevPoll === undefined) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
      else process.env.KILO_OPENROUTER_BATCH_POLL_MS = prevPoll
    }
  })

  test("poll surfaces fatal HTTP status as BatchHttpError", async () => {
    const prevPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    try {
      for (const status of [402, 410]) {
        const mod = await import("@/kilocode/openrouter/batch")
        expect(mod.BatchHttpError).toBeDefined()
        expect(mod.isFatalHttpError).toBeDefined()
        const http = (async () =>
          new Response(JSON.stringify({ error: { message: `fatal ${status}` } }), {
            status,
          })) as unknown as typeof fetch
        const err = await poll({ token: "t", id: "b", fetch: http }).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(mod.BatchHttpError)
        expect((err as HttpError).status).toBe(status)
        expect((err as HttpError).message).toBe(`fatal ${status}`)
        expect(mod.isFatalHttpError(err)).toBe(true)
      }
    } finally {
      if (prevPoll === undefined) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
      else process.env.KILO_OPENROUTER_BATCH_POLL_MS = prevPoll
    }
  })

  test("poll retries transient 404 after create", async () => {
    const id = "batch-1794604808-cfaxmZDFzwAYgO9fOO6i"
    let gets = 0
    const prevPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    try {
      const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.endsWith("/v1/batches") && init?.method === "POST") {
          return new Response(JSON.stringify({ id, status: "validating" }), { status: 202 })
        }
        if (url.includes(id) && init?.method !== "DELETE") {
          gets++
          if (gets < 2) {
            return new Response(JSON.stringify({ error: { message: `Batch job ${id} not found` } }), { status: 404 })
          }
          return new Response(
            JSON.stringify({
              id,
              status: "completed",
              results: [
                {
                  custom_id: "c1",
                  response: { status_code: 200, body: { choices: [{ message: { content: "ok" } }] } },
                },
              ],
            }),
            { status: 200 },
          )
        }
        return new Response("not found", { status: 404 })
      }) as unknown as typeof fetch
      const done = await poll({ token: "t", id, fetch: http })
      expect(done.status).toBe("completed")
      expect(gets).toBe(2)
    } finally {
      if (prevPoll === undefined) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
      else process.env.KILO_OPENROUTER_BATCH_POLL_MS = prevPoll
    }
  })
})
