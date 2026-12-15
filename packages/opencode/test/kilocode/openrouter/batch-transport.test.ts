import { describe, expect, test } from "bun:test"
import * as Stream from "effect/Stream"
import { Effect } from "effect"
import { jsonSchema, tool, type JSONSchema7 } from "ai"
import { OpenRouterBatchTransport, resolveOpenRouterKey } from "@/kilocode/openrouter/batch-transport"
import { createBatchFetch } from "../../lib/openrouter-batch-server"
import type { Provider } from "@/provider/provider"

const model = {
  providerID: "openrouter",
  api: { id: "anthropic/claude-haiku-5.5-batch" },
  openrouterBatch: true,
  capabilities: {},
} as Provider.Model

async function capture(id: string, schema?: JSONSchema7) {
  process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
  const mock = createBatchFetch({
    statuses: [
      {
        status: "completed",
        results: [
          {
            custom_id: "kilo-user-1",
            response: {
              status_code: 200,
              body: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] },
            },
          },
        ],
      },
    ],
  })
  const stream = OpenRouterBatchTransport.stream({
    sessionID: "ses_test" as never,
    userMessageID: "user-1" as never,
    model: {
      id,
      providerID: "openrouter",
      api: { id },
      openrouterBatch: true,
      capabilities: {},
    } as Provider.Model,
    auth: { type: "api", key: "sk-test" },
    prepared: {
      system: [],
      messages: [{ role: "user", content: "hi" }],
      tools: {
        read: tool({
          description: "Read a file",
          inputSchema: jsonSchema(
            (schema ?? {
              type: "object",
              properties: { filePath: { type: "string" } },
              required: ["filePath"],
              additionalProperties: false,
            }) as JSONSchema7,
          ),
          execute: async () => "",
        }),
      },
      params: { maxOutputTokens: 1024, options: {} },
      messageTransformOptions: {},
      headers: {},
    },
    abort: new AbortController().signal,
    fetch: mock.fetch,
  })
  await Effect.runPromise(Stream.runCollect(stream))
  const body = (
    mock.posts[0] as {
      requests?: Array<{ body?: { tools?: Array<{ function?: { parameters?: unknown } }> } }>
    }
  ).requests?.[0]?.body
  return body?.tools?.at(0)?.function?.parameters
}

describe("batch transport stream", () => {
  test("completes with assistant text", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const mock = createBatchFetch({
      statuses: [
        { status: "in_progress", results: null },
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-user-1",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "batch ok" } }] },
              },
            },
          ],
        },
      ],
    })

    const stream = OpenRouterBatchTransport.stream({
      sessionID: "ses_test" as never,
      userMessageID: "user-1" as never,
      model,
      auth: { type: "api", key: "sk-test" },
      prepared: {
        system: [],
        messages: [{ role: "user", content: "hi" }],
        tools: {},
        params: { maxOutputTokens: 1024, options: {} },
        messageTransformOptions: {},
        headers: {},
      },
      abort: new AbortController().signal,
      fetch: mock.fetch,
    })

    const events = await Effect.runPromise(Stream.runCollect(stream))
    const text = [...events]
      .filter((e) => e.type === "text-delta")
      .map((e) => e.text)
      .join("")
    expect(text).toBe("batch ok")
    expect(mock.posts.length).toBe(1)
    const body = (mock.posts[0] as { requests?: Array<{ body?: { max_tokens?: number } }> }).requests?.[0]?.body
    expect(body?.max_tokens).toBe(1024)
  })

  test("sends the selected reasoning effort on the batch body", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-user-1",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] },
              },
            },
          ],
        },
      ],
    })

    const stream = OpenRouterBatchTransport.stream({
      sessionID: "ses_test" as never,
      userMessageID: "user-1" as never,
      model,
      auth: { type: "api", key: "sk-test" },
      prepared: {
        system: [],
        messages: [{ role: "user", content: "hi" }],
        tools: {},
        params: { maxOutputTokens: 1024, options: { reasoning: { effort: "high" }, temperature: 0 } },
        messageTransformOptions: {},
        headers: {},
      },
      abort: new AbortController().signal,
      fetch: mock.fetch,
    })

    await Effect.runPromise(Stream.runCollect(stream))
    const body = (
      mock.posts[0] as { requests?: Array<{ body?: { reasoning?: { effort?: string }; provider_options?: unknown } }> }
    ).requests?.[0]?.body
    expect(body?.reasoning).toEqual({ effort: "high" })
    expect(body).not.toHaveProperty("provider_options")
  })

  test("unwraps AI SDK tool schema and strips additionalProperties for Gemini models", async () => {
    expect(await capture("google/gemini-4-neon:batch")).toEqual({
      type: "object",
      properties: { filePath: { type: "string" } },
      required: ["filePath"],
    })
  })

  test("preserves additionalProperties for non-Google models", async () => {
    expect(await capture("openai/gpt-6.2-sol:batch")).toEqual({
      type: "object",
      properties: { filePath: { type: "string" } },
      required: ["filePath"],
      additionalProperties: false,
    })
  })

  test("rewrites Google-rejected keywords without touching property names or literal values", async () => {
    const schema = {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      properties: {
        const: { type: "string" },
        mode: { const: "fast" },
        level: { oneOf: [{ type: "string" }, { type: "number" }] },
        ref: { $ref: "#/$defs/x", description: "kept sibling" },
        choice: { type: "object", enum: [{ $ref: "v1" }] },
      },
      required: ["const"],
    } as unknown as JSONSchema7
    expect(await capture("google/gemini-4-neon:batch", schema)).toEqual({
      type: "object",
      properties: {
        const: { type: "string" },
        mode: { enum: ["fast"] },
        level: { anyOf: [{ type: "string" }, { type: "number" }] },
        ref: { description: "kept sibling" },
        choice: { type: "object", enum: [{ $ref: "v1" }] },
      },
      required: ["const"],
    })
  })

  test("HL-7 follow-up step issues a second batch POST", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    process.env.OPENROUTER_API_KEY = "sk-test"
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-user-1",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "one" } }] },
              },
            },
          ],
        },
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-user-2",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "two" } }] },
              },
            },
          ],
        },
      ],
    })
    const input = {
      sessionID: "ses_test" as never,
      model,
      auth: { type: "api" as const, key: "sk-test" },
      prepared: {
        system: [] as string[],
        messages: [{ role: "user" as const, content: "hi" }],
        tools: {},
        params: { maxOutputTokens: 1024, options: {} },
        messageTransformOptions: {},
        headers: {},
      },
      abort: new AbortController().signal,
      fetch: mock.fetch,
    }
    for (const id of ["user-1", "user-2"]) {
      const stream = OpenRouterBatchTransport.stream({ ...input, userMessageID: id as never })
      await Effect.runPromise(Stream.runCollect(stream))
    }
    expect(mock.posts.length).toBe(2)
  })

  test("resumes poll when store row exists for same turn", async () => {
    const { OpenRouterBatchStore } = await import("@/kilocode/openrouter/batch-store")
    OpenRouterBatchStore.upsert({
      batchId: "batch_mock_1",
      customId: "kilo-user-1",
      sessionID: "ses_test" as never,
      userMessageID: "user-1" as never,
      model: "m",
      providerID: "openrouter",
      createdAt: new Date().toISOString(),
    })
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-user-1",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "resumed" } }] },
              },
            },
          ],
        },
      ],
    })
    const stream = OpenRouterBatchTransport.stream({
      sessionID: "ses_test" as never,
      userMessageID: "user-1" as never,
      model,
      auth: { type: "api", key: "sk-test" },
      prepared: {
        system: [],
        messages: [{ role: "user", content: "hi" }],
        tools: {},
        params: { maxOutputTokens: 1024, options: {} },
        messageTransformOptions: {},
        headers: {},
      },
      abort: new AbortController().signal,
      fetch: mock.fetch,
    })
    const events = await Effect.runPromise(Stream.runCollect(stream))
    expect(mock.posts.length).toBe(0)
    expect(events.some((e) => e.type === "text-delta" && e.text === "resumed")).toBe(true)
    OpenRouterBatchStore.clear("kilo-user-1")
  })
})

describe("batch transport message normalization", () => {
  test("batch POST replays reasoning parts in tool-loop history", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: "kilo-user-1",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] },
              },
            },
          ],
        },
      ],
    })

    const stream = OpenRouterBatchTransport.stream({
      sessionID: "ses_test" as never,
      userMessageID: "user-1" as never,
      model,
      auth: { type: "api", key: "sk-test" },
      prepared: {
        system: [],
        messages: [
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
            content: [
              { type: "tool-result", toolCallId: "c1", toolName: "bash", output: { type: "text", value: "a\nb" } },
            ],
          },
        ],
        tools: {},
        params: { maxOutputTokens: 1024, options: {} },
        messageTransformOptions: {},
        headers: {},
      },
      abort: new AbortController().signal,
      fetch: mock.fetch,
    })

    await Effect.runPromise(Stream.runCollect(stream))
    const messages = (
      mock.posts[0] as {
        requests?: Array<{ body?: { messages?: Array<{ role?: string; content?: unknown }> } }>
      }
    ).requests?.[0]?.body?.messages
    const assistant = messages?.find((m) => m.role === "assistant")
    expect(assistant?.content).toBeNull()
    expect((assistant as { reasoning?: string } | undefined)?.reasoning).toBe("use bash")
    expect((assistant as { tool_calls?: unknown[] }).tool_calls?.length).toBe(1)
    expect(JSON.stringify(messages)).not.toMatch(/"type":"reasoning"/)
    expect(JSON.stringify(messages)).not.toMatch(/"type":"tool-call"/)
  })
})

describe("resolveOpenRouterKey", () => {
  test("reads provider options when auth is missing", () => {
    expect(
      resolveOpenRouterKey({
        provider: { options: { apiKey: " sk-or-1 " } },
        env: {},
      }),
    ).toBe("sk-or-1")
  })
})
