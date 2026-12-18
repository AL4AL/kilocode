import { describe, expect, test } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { OpenRouterBatchActive } from "@/kilocode/openrouter/batch-active"
import { clearWaitingBatch } from "@/kilocode/openrouter/batch-status"
import { OpenRouterBatchStore } from "@/kilocode/openrouter/batch-store"
import { SessionID, MessageID } from "@/session/schema"
import { createBatchFetch } from "../../lib/openrouter-batch-server"

const sid = SessionID.make("ses_cancel")
const uid = MessageID.make("msg_cancel")
const customId = `kilo-${uid}`

function isolate() {
  const prev = Global.Path.state
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-batch-active-"))
  Global.Path.state = dir
  return () => {
    Global.Path.state = prev
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function env(key: string, value: string | undefined) {
  const prev = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  return () => {
    if (prev === undefined) delete process.env[key]
    else process.env[key] = prev
  }
}

function seed(fetch: typeof globalThis.fetch, token = "sk-test") {
  const abort = new AbortController()
  OpenRouterBatchStore.upsert({
    batchId: "batch_cancel_1",
    customId,
    sessionID: sid,
    userMessageID: uid,
    model: "m",
    providerID: "openrouter",
    createdAt: new Date().toISOString(),
  })
  OpenRouterBatchActive.set(sid, { batchId: "batch_cancel_1", customId, abort, token, fetch })
  return abort
}

// Warm dynamic status imports so tight deadline tests measure cancelTurn, not module loading.
async function warm() {
  await clearWaitingBatch(sid)
}

describe("OpenRouterBatchActive.cancelTurn", () => {
  test("cancel 403 keeps the row detached and inspects via GET", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
        cancel: { status: 403, body: { error: { message: "cancellation disabled" } } },
      })
      const abort = seed(mock.fetch)
      expect(await OpenRouterBatchActive.cancelTurn(sid)).toBe(true)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
      expect(mock.cancels).toEqual(["batch_cancel_1"])
      expect(mock.requests).toContainEqual({
        method: "POST",
        url: "https://openrouter.ai/api/v1/batches/batch_cancel_1/cancel",
      })
      expect(mock.requests.some((row) => row.method === "GET")).toBe(true)
      expect(OpenRouterBatchActive.get(sid)).toBeUndefined()
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("cancel 409 on a completed batch preserves the result row", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [
          {
            status: "completed",
            results: [
              {
                custom_id: customId,
                response: {
                  status_code: 200,
                  body: { choices: [{ finish_reason: "stop", message: { content: "paid result" } }] },
                },
              },
            ],
          },
        ],
        cancel: { status: 409, body: { error: { message: "batch already ended" } } },
      })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
      expect(mock.requests.some((row) => row.method === "GET")).toBe(true)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("cancel network failure keeps the row detached", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
        cancel: { error: "connection reset" },
      })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("cancel 200 completed with results preserves the row for backfill", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
        cancel: {
          body: {
            status: "completed",
            results: [
              {
                custom_id: customId,
                response: {
                  status_code: 200,
                  body: { choices: [{ finish_reason: "stop", message: { content: "completed first" } }] },
                },
              },
            ],
          },
        },
      })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("cancel success clears the row", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
      })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
      expect(mock.requests).toContainEqual({
        method: "POST",
        url: "https://openrouter.ai/api/v1/batches/batch_cancel_1/cancel",
      })
      expect(mock.requests.some((row) => row.method === "DELETE")).toBe(false)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("cancel 404 treats the batch as gone and clears the row", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
        cancel: { status: 404, body: { error: { message: "not found" } } },
      })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
      expect(mock.requests).toContainEqual({
        method: "POST",
        url: "https://openrouter.ai/api/v1/batches/batch_cancel_1/cancel",
      })
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("non-terminal cancel verification is bounded by timeout and detaches", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "30")
    try {
      await warm()
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
        cancel: { body: { status: "in_progress", results: null } },
      })
      const abort = seed(mock.fetch)
      const started = Date.now()
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(Date.now() - started).toBeLessThan(1000)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("cancel 200 without batch body inspects and detaches instead of clearing", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    try {
      const mock = createBatchFetch({
        statuses: [{ status: "in_progress", results: null }],
        cancel: { body: "" },
      })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
      expect(mock.requests.some((row) => row.method === "POST" && row.url.endsWith("/cancel"))).toBe(true)
      expect(mock.requests.some((row) => row.method === "GET")).toBe(true)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("one deadline bounds cancelTurn across multiple rows", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "100")
    const clearKey = env("OPENROUTER_API_KEY", "sk-test")
    try {
      await warm()
      const uidA = MessageID.make("msg_deadline_a")
      const uidB = MessageID.make("msg_deadline_b")
      const customA = `kilo-${uidA}`
      const customB = `kilo-${uidB}`
      const abort = new AbortController()
      OpenRouterBatchStore.upsert({
        batchId: "batch_deadline_a",
        customId: customA,
        sessionID: sid,
        userMessageID: uidA,
        model: "m",
        providerID: "openrouter",
        createdAt: new Date().toISOString(),
      })
      OpenRouterBatchStore.upsert({
        batchId: "batch_deadline_b",
        customId: customB,
        sessionID: sid,
        userMessageID: uidB,
        model: "m",
        providerID: "openrouter",
        createdAt: new Date().toISOString(),
      })
      const pending = Promise.withResolvers<Response>()
      const hang: typeof fetch = Object.assign(() => pending.promise, { preconnect: () => undefined })
      OpenRouterBatchActive.set(sid, {
        batchId: "batch_deadline_a",
        customId: customA,
        abort,
        token: "sk-test",
        fetch: hang,
      })
      const started = Date.now()
      expect(await OpenRouterBatchActive.cancelTurn(sid)).toBe(true)
      const elapsed = Date.now() - started
      expect(elapsed).toBeLessThan(200)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customA)?.detached).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customB)?.detached).toBe(true)
      expect(OpenRouterBatchActive.get(sid)).toBeUndefined()
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearKey()
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("skips already-detached rows when cancelling", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearTimeout = env("KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS", "5000")
    const clearKey = env("OPENROUTER_API_KEY", "sk-test")
    const original = globalThis.fetch
    let stray = 0
    globalThis.fetch = Object.assign(
      async () => {
        stray++
        return new Response(JSON.stringify({ id: "batch_old_detached", status: "cancelled" }), { status: 200 })
      },
      { preconnect: () => undefined },
    )
    try {
      const oldUid = MessageID.make("msg_old_detached")
      const oldCustom = `kilo-${oldUid}`
      OpenRouterBatchStore.upsert({
        batchId: "batch_old_detached",
        customId: oldCustom,
        sessionID: sid,
        userMessageID: oldUid,
        model: "m",
        providerID: "openrouter",
        createdAt: new Date().toISOString(),
        detached: true,
      })
      const mock = createBatchFetch({ statuses: [{ status: "in_progress", results: null }] })
      const abort = seed(mock.fetch)
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(mock.cancels).toEqual(["batch_cancel_1"])
      expect(OpenRouterBatchStore.byCustom(oldCustom)?.detached).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
      expect(stray).toBe(0)
    } finally {
      globalThis.fetch = original
      OpenRouterBatchActive.clear(sid)
      clearKey()
      clearTimeout()
      clearPoll()
      clear()
    }
  })

  test("missing token detaches the row without clearing it", async () => {
    const clear = isolate()
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    const clearKey = env("OPENROUTER_API_KEY", undefined)
    try {
      const mock = createBatchFetch({ statuses: [{ status: "in_progress", results: null }] })
      const abort = seed(mock.fetch, "")
      await OpenRouterBatchActive.cancelTurn(sid)
      expect(abort.signal.aborted).toBe(true)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
      expect(mock.requests.length).toBe(0)
    } finally {
      OpenRouterBatchActive.clear(sid)
      clearKey()
      clearPoll()
      clear()
    }
  })
})
