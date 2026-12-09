import { describe, expect, test } from "bun:test"
import { normalizeBatchMessages } from "@/kilocode/openrouter/batch-messages"

describe("normalizeBatchMessages", () => {
  test("keeps plaintext reasoning off content and on the message", () => {
    const wire = normalizeBatchMessages([
      { role: "user", content: "list files" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "use bash" },
          { type: "tool-call", toolCallId: "c1", toolName: "bash", input: { command: "ls" } },
        ],
      },
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "c1", toolName: "bash", output: { type: "text", value: "a\nb" } }],
      },
    ])
    const assistant = wire.find((m) => m.role === "assistant")
    expect(assistant).toBeDefined()
    expect(assistant?.content).toBeNull()
    expect(assistant?.reasoning).toBe("use bash")
    expect(assistant?.reasoning_details).toBeUndefined()
    expect((assistant as { tool_calls?: unknown[] }).tool_calls?.length).toBe(1)
    const tool = wire.find((m) => m.role === "tool")
    expect(tool?.content).toBe("a\nb")
    expect(tool?.tool_call_id).toBe("c1")
    expect(JSON.stringify(wire)).not.toContain('"type":"tool-call"')
    expect(JSON.stringify(wire)).not.toContain('"type":"reasoning"')
  })

  test("replays signed reasoning as reasoning_details", () => {
    const wire = normalizeBatchMessages([
      {
        role: "assistant",
        content: [
          {
            type: "reasoning",
            text: "think",
            providerOptions: { anthropic: { signature: "sig-1" } },
          },
          { type: "tool-call", toolCallId: "c1", toolName: "bash", input: { command: "ls" } },
        ],
      },
    ])
    const assistant = wire.find((m) => m.role === "assistant")
    expect(assistant?.reasoning).toBeUndefined()
    expect(assistant?.reasoning_details).toEqual([
      { type: "reasoning.text", text: "think", signature: "sig-1", format: "anthropic-claude-v1" },
    ])
  })

  test("keeps provider reasoning details verbatim", () => {
    const details = [
      { type: "reasoning.encrypted", data: "abc", index: 0 },
      { type: "reasoning.text", text: "t", signature: "s", index: 0 },
    ]
    const wire = normalizeBatchMessages([
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "t", providerOptions: { openrouter: { reasoning_details: details } } },
          { type: "tool-call", toolCallId: "c1", toolName: "bash", input: {} },
        ],
      },
    ])
    expect(wire.find((m) => m.role === "assistant")?.reasoning_details).toEqual(details)
  })

  test("strips AI SDK-only provider options from content parts", () => {
    const wire = normalizeBatchMessages([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "hi",
            providerOptions: { openrouter: { cacheControl: { type: "ephemeral" } } },
          },
        ],
      },
    ])
    expect(wire[0]?.content).toEqual([{ type: "text", text: "hi" }])
  })

  test("strip mode drops reasoning entirely", () => {
    const wire = normalizeBatchMessages(
      [
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "use bash" },
            { type: "tool-call", toolCallId: "c1", toolName: "bash", input: { command: "ls" } },
          ],
        },
      ],
      "strip",
    )
    const assistant = wire.find((m) => m.role === "assistant")
    expect(assistant?.reasoning).toBeUndefined()
    expect(assistant?.reasoning_details).toBeUndefined()
    expect(assistant?.content).toBeNull()
  })

  test("keeps text in content when reasoning and text share a turn", () => {
    const wire = normalizeBatchMessages([
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "think" },
          { type: "text", text: "done" },
        ],
      },
    ])
    expect(wire[0]).toEqual({ role: "assistant", content: "done", reasoning: "think" })
  })
})
