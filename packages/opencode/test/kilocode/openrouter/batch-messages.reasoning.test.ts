import { describe, expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import { normalizeBatchMessages } from "@/kilocode/openrouter/batch-messages"

// Regression for reasoning continuity across an OpenRouter batch tool loop:
// the batch result stores a reasoning part, and the next batch line must replay
// it (plaintext `reasoning` or structured `reasoning_details`) instead of
// dropping it. `strip` stays available as the retry fallback.

const history = (options?: {
  signature?: string
  details?: Array<Record<string, string | number>>
}): ModelMessage[] => [
  { role: "user", content: "list files" },
  {
    role: "assistant",
    content: [
      {
        type: "reasoning",
        text: "use bash to list files",
        ...(options?.signature || options?.details
          ? {
              providerOptions: {
                ...(options?.signature ? { anthropic: { signature: options.signature } } : {}),
                ...(options?.details ? { openrouter: { reasoning_details: options.details } } : {}),
              },
            }
          : {}),
      },
      { type: "tool-call", toolCallId: "c1", toolName: "bash", input: { command: "ls" } },
    ],
  },
  {
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "c1", toolName: "bash", output: { type: "text", value: "a\nb" } }],
  },
]

describe("batch tool-loop reasoning replay", () => {
  test("second step keeps the first step reasoning", () => {
    const wire = normalizeBatchMessages(history())
    const assistant = wire.find((m) => m.role === "assistant")
    expect(assistant?.reasoning).toBe("use bash to list files")
    expect(assistant?.content).toBeNull()
    expect((assistant as { tool_calls?: unknown[] }).tool_calls?.length).toBe(1)
    expect(wire.find((m) => m.role === "tool")?.tool_call_id).toBe("c1")
  })

  test("second step keeps a signed thinking block", () => {
    const wire = normalizeBatchMessages(history({ signature: "sig" }))
    expect(wire.find((m) => m.role === "assistant")?.reasoning_details).toEqual([
      { type: "reasoning.text", text: "use bash to list files", signature: "sig", format: "anthropic-claude-v1" },
    ])
  })

  test("strip retry removes reasoning but keeps a valid tool call", () => {
    const wire = normalizeBatchMessages(history({ signature: "sig" }), "strip")
    const assistant = wire.find((m) => m.role === "assistant")
    expect(assistant?.reasoning).toBeUndefined()
    expect(assistant?.reasoning_details).toBeUndefined()
    expect(assistant?.content).toBeNull()
    expect((assistant as { tool_calls?: unknown[] }).tool_calls?.length).toBe(1)
    expect(JSON.stringify(wire)).not.toContain('"type":"reasoning"')
  })
})
