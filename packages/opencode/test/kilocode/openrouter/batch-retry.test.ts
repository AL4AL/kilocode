import { describe, expect, test } from "bun:test"
import { OpenRouterBatchRetry } from "@/kilocode/openrouter/batch-retry"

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
