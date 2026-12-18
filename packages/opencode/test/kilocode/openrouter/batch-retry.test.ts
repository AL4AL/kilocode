import { describe, expect, test } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { OpenRouterBatchRetry } from "@/kilocode/openrouter/batch-retry"
import { OpenRouterBatchStore } from "@/kilocode/openrouter/batch-store"
import { MessageID, SessionID } from "@/session/schema"

describe("OpenRouterBatchRetry.retryableError", () => {
  test("matches unsupported reasoning batch validation", () => {
    expect(
      OpenRouterBatchRetry.retryableError({
        name: "UnknownError",
        data: {
          message:
            "Batch request 'kilo-x' contains unsupported 'reasoning' content. Batch does not support this content.",
        },
      }),
    ).toBe(true)
  })

  test("rejects unrelated errors", () => {
    expect(OpenRouterBatchRetry.retryableError({ name: "UnknownError", data: { message: "rate limited" } })).toBe(false)
  })
})
describe("OpenRouterBatchRetry strip fallback", () => {
  test("reasoningError only matches reasoning rejections", () => {
    expect(OpenRouterBatchRetry.reasoningError({ message: "unsupported 'reasoning' content" })).toBe(true)
    expect(OpenRouterBatchRetry.reasoningError({ data: { message: "unsupported reasoning" } })).toBe(true)
    expect(OpenRouterBatchRetry.reasoningError({ message: "unsupported 'tool-call' content" })).toBe(false)
  })

  test("marks a turn for strip on its next POST", () => {
    OpenRouterBatchRetry.markStrip("user-strip-1" as never)
    expect(OpenRouterBatchRetry.needsStrip("user-strip-1" as never)).toBe(true)
    expect(OpenRouterBatchRetry.needsStrip("user-strip-2" as never)).toBe(false)
    OpenRouterBatchRetry.clearStrip("user-strip-1" as never)
    expect(OpenRouterBatchRetry.needsStrip("user-strip-1" as never)).toBe(false)
  })
})

describe("OpenRouterBatchRetry.clearForResume", () => {
  test("preserves detached rows and marks strip for reasoning errors", () => {
    const prev = Global.Path.state
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kilo-batch-retry-"))
    Global.Path.state = dir
    const sid = SessionID.make("ses_resume")
    const uid = MessageID.make("msg_resume")
    const customId = `kilo-${uid}`
    OpenRouterBatchStore.upsert({
      batchId: "batch_resume",
      customId,
      sessionID: sid,
      userMessageID: uid,
      model: "m",
      providerID: "openrouter",
      createdAt: new Date().toISOString(),
      detached: true,
    })
    try {
      OpenRouterBatchRetry.clearForResume({
        sessionID: sid,
        assistantMessageID: MessageID.make("msg_assistant"),
        userMessageID: uid,
        error: { message: "rate limited" },
      })
      expect(OpenRouterBatchStore.byCustom(customId)?.batchId).toBe("batch_resume")
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
      expect(OpenRouterBatchRetry.needsStrip(uid)).toBe(false)

      OpenRouterBatchRetry.clearForResume({
        sessionID: sid,
        assistantMessageID: MessageID.make("msg_assistant"),
        userMessageID: uid,
        error: { message: "unsupported 'reasoning' content" },
      })
      expect(OpenRouterBatchStore.byCustom(customId)?.batchId).toBe("batch_resume")
      expect(OpenRouterBatchStore.byCustom(customId)?.detached).toBe(true)
      expect(OpenRouterBatchRetry.needsStrip(uid)).toBe(true)
    } finally {
      OpenRouterBatchRetry.clearStrip(uid)
      Global.Path.state = prev
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
