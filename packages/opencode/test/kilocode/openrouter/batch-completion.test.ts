import { describe, expect, test } from "bun:test"
import { fromResult } from "@/kilocode/openrouter/batch-completion"

describe("batch completion events", () => {
  test("maps assistant text", () => {
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          choices: [{ finish_reason: "stop", message: { content: "hello" } }],
        },
      },
    })
    expect(events.some((e) => (e.type === "text-delta" && e.type === "text-delta" ? e.text === "hello" : false))).toBe(
      true,
    )
    expect(events.at(-1)?.type).toBe("finish")
  })

  test("maps openrouter cost metadata", () => {
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0012 },
        },
      },
    })
    const step = events.find((e) => e.type === "step-finish")
    const or =
      step?.type === "step-finish"
        ? (step.providerMetadata?.openrouter as { usage?: { cost?: number } } | undefined)
        : undefined
    expect(or?.usage?.cost).toBe(0.0012)
  })

  test("rejects empty completion with body error", () => {
    expect(() =>
      fromResult({
        custom_id: "x",
        response: {
          status_code: 200,
          body: { error: { message: "Upstream provider error" } },
        },
      }),
    ).toThrow("Upstream provider error")
  })

  test("maps tool calls", () => {
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                tool_calls: [{ id: "tc1", function: { name: "read", arguments: "{}" } }],
              },
            },
          ],
        },
      },
    })
    expect(events.some((e) => e.type === "tool-call" && e.name === "read")).toBe(true)
  })
})

describe("batch completion reasoning replay", () => {
  test("maps reasoning_details text and keeps the structured blocks on step-finish", () => {
    const details = [{ type: "reasoning.text", text: "think", signature: "sig", index: 0 }]
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          choices: [{ finish_reason: "stop", message: { content: "ok", reasoning_details: details } }],
        },
      },
    })
    expect(events.some((e) => e.type === "reasoning-delta" && e.text === "think")).toBe(true)
    const step = events.find((e) => e.type === "step-finish")
    const meta =
      step?.type === "step-finish"
        ? (step.providerMetadata?.openrouter as { reasoning_details?: unknown } | undefined)
        : undefined
    expect(meta?.reasoning_details).toEqual(details)
  })

  test("keeps encrypted-only details without emitting empty reasoning text", () => {
    const details = [{ type: "reasoning.encrypted", data: "abc", index: 0 }]
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          choices: [{ finish_reason: "stop", message: { content: "ok", reasoning_details: details } }],
        },
      },
    })
    expect(events.some((e) => e.type === "reasoning-delta")).toBe(false)
    const step = events.find((e) => e.type === "step-finish")
    const meta =
      step?.type === "step-finish"
        ? (step.providerMetadata?.openrouter as { reasoning_details?: unknown } | undefined)
        : undefined
    expect(meta?.reasoning_details).toEqual(details)
  })
})

describe("batch completion refusal classification", () => {
  test("classifies an Anthropic refusal as refusal", () => {
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          provider: "Anthropic",
          choices: [
            {
              finish_reason: "content_filter",
              message: { content: null, refusal: "I can't help with that." },
            },
          ],
        },
      },
    })
    expect(events.at(-1)).toMatchObject({ type: "finish", reason: "refusal" })
  })

  test("trusts refusal text even when the finish reason is stop", () => {
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          provider: "Anthropic",
          choices: [
            {
              finish_reason: "stop",
              message: { content: null, refusal: "I can't help with that." },
            },
          ],
        },
      },
    })
    expect(events.at(-1)).toMatchObject({ type: "finish", reason: "refusal" })
    expect(events.some((event) => event.type === "text-delta" && event.text === "I can't help with that.")).toBe(true)
  })

  test("keeps a moderation filter as content-filter", () => {
    const events = fromResult({
      custom_id: "x",
      response: {
        status_code: 200,
        body: {
          provider: "OpenAI",
          choices: [{ finish_reason: "content_filter", message: { content: null } }],
        },
      },
    })
    expect(events.at(-1)).toMatchObject({ type: "finish", reason: "content-filter" })
  })
})
