import { afterEach, describe, expect, test } from "bun:test"
import * as Stream from "effect/Stream"
import { Effect } from "effect"
import { jsonSchema, tool, type JSONSchema7 } from "ai"
import { OpenRouterBatchTransport, resolveOpenRouterKey } from "@/kilocode/openrouter/batch-transport"
import { OpenRouterBatchStore } from "@/kilocode/openrouter/batch-store"
import { createBatchFetch } from "../../lib/openrouter-batch-server"
import type { Provider } from "@/provider/provider"

const initialPoll = process.env.KILO_OPENROUTER_BATCH_POLL_MS
const initialKey = process.env.OPENROUTER_API_KEY

afterEach(() => {
  if (initialPoll == null) delete process.env.KILO_OPENROUTER_BATCH_POLL_MS
  else process.env.KILO_OPENROUTER_BATCH_POLL_MS = initialPoll
  if (initialKey == null) delete process.env.OPENROUTER_API_KEY
  else process.env.OPENROUTER_API_KEY = initialKey
})

const model = {
  providerID: "openrouter",
  api: { id: "anthropic/claude-haiku-5.5-batch" },
  openrouterBatch: true,
  capabilities: {},
} as Provider.Model

function stream(uid: string, fetch: typeof globalThis.fetch, abort = new AbortController().signal) {
  return OpenRouterBatchTransport.stream({
    sessionID: "ses_test" as never,
    userMessageID: uid as never,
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
    abort,
    fetch,
  })
}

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

  test("retries transient poll network errors without a duplicate POST", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-transient"
    const customId = `kilo-${uid}`
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: customId,
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "after retry" } }] },
              },
            },
          ],
        },
      ],
    })
    let gets = 0
    const base = mock.fetch
    const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.endsWith("/v1/batches") && init?.method === "POST") return base(input, init)
      gets++
      if (gets <= 2) throw new TypeError("socket hang up")
      return base(input, init)
    }) as unknown as typeof fetch
    try {
      const events = await Effect.runPromise(Stream.runCollect(stream(uid, http)))
      const text = [...events]
        .filter((e) => e.type === "text-delta")
        .map((e) => e.text)
        .join("")
      expect(text).toBe("after retry")
      expect(mock.posts.length).toBe(1)
      expect(gets).toBe(3)
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("resumes a detached stored row without a duplicate POST", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-detached-resume"
    const customId = `kilo-${uid}`
    OpenRouterBatchStore.upsert({
      batchId: "batch_detached_resume",
      customId,
      sessionID: "ses_test" as never,
      userMessageID: uid as never,
      model: "m",
      providerID: "openrouter",
      createdAt: new Date().toISOString(),
      detached: true,
    })
    const mock = createBatchFetch({
      statuses: [
        {
          status: "completed",
          results: [
            {
              custom_id: customId,
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "detached resumed" } }] },
              },
            },
          ],
        },
      ],
    })
    try {
      const events = await Effect.runPromise(Stream.runCollect(stream(uid, mock.fetch)))
      const text = [...events]
        .filter((e) => e.type === "text-delta")
        .map((e) => e.text)
        .join("")
      expect(text).toBe("detached resumed")
      expect(mock.posts.length).toBe(0)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("treats a cancelled batch with usable results as success", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-cancelled-results"
    const customId = `kilo-${uid}`
    const mock = createBatchFetch({
      statuses: [
        {
          status: "cancelled",
          results: [
            {
              custom_id: customId,
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "cancelled result" } }] },
              },
            },
          ],
        },
      ],
    })
    try {
      const events = await Effect.runPromise(Stream.runCollect(stream(uid, mock.fetch)))
      const text = [...events]
        .filter((e) => e.type === "text-delta")
        .map((e) => e.text)
        .join("")
      expect(text).toBe("cancelled result")
      expect(mock.posts.length).toBe(1)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("unusable terminal result clears the row so an explicit retry starts fresh", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-unusable"
    const customId = `kilo-${uid}`
    let posts = 0
    let gets = 0
    const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.endsWith("/v1/batches") && init?.method === "POST") {
        posts++
        return new Response(JSON.stringify({ id: `batch_unusable_${posts}`, status: "validating" }), { status: 202 })
      }
      gets++
      if (gets === 1) {
        return new Response(
          JSON.stringify({
            id: "batch_unusable_1",
            status: "completed",
            results: [{ custom_id: customId, response: { status_code: 200, body: {} } }],
          }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify({
          id: "batch_unusable_2",
          status: "completed",
          results: [
            {
              custom_id: customId,
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "fresh retry" } }] },
              },
            },
          ],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
    try {
      const first = await Effect.runPromise(Stream.runCollect(stream(uid, http))).catch((err: unknown) => err)
      expect(first).toBeInstanceOf(Error)
      expect(first instanceof Error ? first.message : String(first)).toContain("without chat completion body")
      expect(posts).toBe(1)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
      const events = await Effect.runPromise(Stream.runCollect(stream(uid, http)))
      const text = [...events]
        .filter((e) => e.type === "text-delta")
        .map((e) => e.text)
        .join("")
      expect(text).toBe("fresh retry")
      expect(posts).toBe(2)
      expect(gets).toBe(2)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("completed batch with empty results clears the row", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-empty"
    const customId = `kilo-${uid}`
    const mock = createBatchFetch({ statuses: [{ status: "completed", results: [] }] })
    try {
      const err = await Effect.runPromise(Stream.runCollect(stream(uid, mock.fetch))).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect(err instanceof Error ? err.message : String(err)).toContain("without result item")
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("keeps pending row on abort for a later resume", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-abort"
    const customId = `kilo-${uid}`
    const started = Promise.withResolvers<void>()
    const ctrl = new AbortController()
    let posts = 0
    let gets = 0
    const http = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.endsWith("/v1/batches") && init?.method === "POST") {
        posts++
        return new Response(JSON.stringify({ id: "batch_abort_1", status: "validating" }), { status: 202 })
      }
      gets++
      if (gets === 1) {
        started.resolve()
        return new Response(JSON.stringify({ id: "batch_abort_1", status: "in_progress", results: null }), {
          status: 200,
        })
      }
      return new Response(
        JSON.stringify({
          id: "batch_abort_1",
          status: "completed",
          results: [
            {
              custom_id: customId,
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "resumed" } }] },
              },
            },
          ],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
    try {
      const run = Effect.runPromise(Stream.runCollect(stream(uid, http, ctrl.signal))).catch((err: unknown) => err)
      await started.promise
      ctrl.abort()
      expect(await run).toBeInstanceOf(Error)
      expect(OpenRouterBatchStore.byCustom(customId)?.batchId).toBe("batch_abort_1")
      const events = await Effect.runPromise(Stream.runCollect(stream(uid, http)))
      const text = [...events]
        .filter((e) => e.type === "text-delta")
        .map((e) => e.text)
        .join("")
      expect(text).toBe("resumed")
      expect(posts).toBe(1)
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("fatal 402 clears the pending row", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-fatal"
    const customId = `kilo-${uid}`
    OpenRouterBatchStore.upsert({
      batchId: "batch_fatal_1",
      customId,
      sessionID: "ses_test" as never,
      userMessageID: uid as never,
      model: "m",
      providerID: "openrouter",
      createdAt: new Date().toISOString(),
    })
    const http = (async () =>
      new Response(JSON.stringify({ error: { message: "payment required" } }), {
        status: 402,
      })) as unknown as typeof fetch
    try {
      const mod = await import("@/kilocode/openrouter/batch")
      expect(mod.BatchHttpError).toBeDefined()
      const err = await Effect.runPromise(Stream.runCollect(stream(uid, http))).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(mod.BatchHttpError)
      expect((err as { status?: number }).status).toBe(402)
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
  })

  test("non-completed terminal batch clears the pending row", async () => {
    process.env.KILO_OPENROUTER_BATCH_POLL_MS = "1"
    const uid = "user-failed"
    const customId = `kilo-${uid}`
    const mock = createBatchFetch({
      statuses: [{ status: "failed", results: null, error: { message: "provider rejected" } }],
    })
    try {
      const err = await Effect.runPromise(Stream.runCollect(stream(uid, mock.fetch))).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain("provider rejected")
      expect(OpenRouterBatchStore.byCustom(customId)).toBeUndefined()
    } finally {
      OpenRouterBatchStore.clear(customId)
    }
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
