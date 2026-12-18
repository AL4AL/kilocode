import { describe, expect, test } from "bun:test"
import { sweepPending } from "@/kilocode/openrouter/batch-resume"
import { OpenRouterBatchStore } from "@/kilocode/openrouter/batch-store"
import { SessionID, MessageID } from "@/session/schema"
import { createBatchFetch } from "../../lib/openrouter-batch-server"
import { Global } from "@opencode-ai/core/global"
import fs from "fs"
import os from "os"
import path from "path"

function isolate() {
  const prev = Global.Path.state
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-batch-resume-"))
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

function seed(row: { detached?: boolean } = {}) {
  const uid = MessageID.make("msg_detached")
  const customId = `kilo-${uid}`
  OpenRouterBatchStore.upsert({
    batchId: "batch_detached_1",
    customId,
    sessionID: SessionID.make("ses_detached"),
    userMessageID: uid,
    model: "m",
    providerID: "openrouter",
    createdAt: new Date().toISOString(),
    detached: row.detached,
  })
  return customId
}

describe("batch resume sweep", () => {
  test("HL-9 sweep GET completes without duplicate POST", async () => {
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-msg_hl9",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "x" } }] },
              },
            },
          ],
        },
      ],
    })
    const stateDir = path.join(process.cwd(), `.kilo-batch-hl9-${process.pid}`)
    fs.mkdirSync(stateDir, { recursive: true })
    const prev = Global.Path.state
    Global.Path.state = stateDir
    OpenRouterBatchStore.upsert({
      batchId: "batch_hl9",
      customId: "kilo-msg_hl9",
      sessionID: SessionID.make("ses_hl9"),
      userMessageID: MessageID.make("msg_hl9"),
      model: "anthropic/claude-haiku-5.5-batch",
      providerID: "openrouter",
      createdAt: new Date().toISOString(),
    })
    process.env.OPENROUTER_API_KEY = "sk-test"
    try {
      await sweepPending({ fetch: mock.fetch })
      expect(mock.posts.length).toBe(0)
      expect(mock.fetch).toBeDefined()
    } finally {
      Global.Path.state = prev
      fs.rmSync(stateDir, { recursive: true, force: true })
      OpenRouterBatchStore.clear("kilo-msg_hl9")
    }
  })

  test("detached non-terminal row stays quiet and only GETs", async () => {
    const clear = isolate()
    const clearKey = env("OPENROUTER_API_KEY", "sk-test")
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    try {
      const mock = createBatchFetch({ statuses: [{ status: "in_progress", results: null }] })
      const customId = seed({ detached: true })
      await sweepPending({ fetch: mock.fetch })
      await sweepPending({ fetch: mock.fetch })
      expect(mock.posts.length).toBe(0)
      expect(mock.requests.every((row) => row.method === "GET")).toBe(true)
      expect(mock.requests.length).toBe(2)
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
    } finally {
      clearPoll()
      clearKey()
      clear()
    }
  })

  test("detached terminal row without results is cleared", async () => {
    const clear = isolate()
    const clearKey = env("OPENROUTER_API_KEY", "sk-test")
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    try {
      const mock = createBatchFetch({ statuses: [{ status: "cancelled", results: null }] })
      const customId = seed({ detached: true })
      await sweepPending({ fetch: mock.fetch })
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      clearPoll()
      clearKey()
      clear()
    }
  })

  test("fatal HTTP error clears the row during sweep", async () => {
    const clear = isolate()
    const clearKey = env("OPENROUTER_API_KEY", "sk-test")
    const clearPoll = env("KILO_OPENROUTER_BATCH_POLL_MS", "1")
    try {
      const http = (async () =>
        new Response(JSON.stringify({ error: { message: "gone" } }), { status: 410 })) as unknown as typeof fetch
      const customId = seed({ detached: true })
      await sweepPending({ fetch: http })
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      clearPoll()
      clearKey()
      clear()
    }
  })
})
