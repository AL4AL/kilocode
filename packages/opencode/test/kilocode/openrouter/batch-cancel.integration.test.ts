import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Stream from "effect/Stream"
import { Effect, Fiber } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { provideTmpdirServer } from "../../fixture/fixture"
import { pollWithTimeout, testEffect, testEffectShared } from "../../lib/effect"
import { Session } from "@/session/session"
import { SessionPrompt } from "@/session/prompt"
import { OpenRouterBatchStore } from "@/kilocode/openrouter/batch-store"
import { OpenRouterBatchActive } from "@/kilocode/openrouter/batch-active"
import { sweepPending } from "@/kilocode/openrouter/batch-resume"
import { InstanceRef } from "@/effect/instance-ref"
import { context as instanceContext } from "@/project/instance-context"
import type { Timeline } from "../../lib/openrouter-batch-server"
import {
  batchIntegrationRoot,
  installBatchMock,
  openRouterBatchModel,
  openRouterProviderConfig,
} from "./batch-integration-harness"

setDefaultTimeout(60_000)

import { RuntimeFlags } from "@/effect/runtime-flags"

const layer = LayerNode.compile(batchIntegrationRoot, [[RuntimeFlags.node, RuntimeFlags.layer({ client: "test" })]])

const it = testEffect(layer)
const shared = testEffectShared(layer)

describe("batch cancel integration", () => {
  it.instance(
    "HL-5 cancel mid-poll calls POST /cancel and clears store row",
    () =>
      provideTmpdirServer(
        ({ dir, llm }) =>
          Effect.gen(function* () {
            const restore = installBatchMock({
              statuses: Array.from({ length: 30 }, () => ({
                status: "in_progress" as const,
                results: null,
                delayMs: 100,
              })),
            })
            try {
              const prompt = yield* SessionPrompt.Service
              const sessions = yield* Session.Service
              const chat = yield* sessions.create({ title: "cancel" })
              const run = yield* prompt
                .prompt({
                  sessionID: chat.id,
                  agent: "chat",
                  model: openRouterBatchModel,
                  parts: [{ type: "text", text: "cancel me" }],
                })
                .pipe(Effect.forkChild({ startImmediately: true }))
              yield* pollWithTimeout(
                Effect.sync(() => (restore.mock.posts.length === 1 ? true : undefined)),
                "batch not posted",
              )
              yield* Effect.promise(() => OpenRouterBatchActive.cancelTurn(chat.id))
              yield* Fiber.interrupt(run).pipe(Effect.ignore)
              expect(restore.mock.cancels.length).toBe(1)
              expect(restore.mock.requests.some((row) => row.method === "POST" && row.url.endsWith("/cancel"))).toBe(
                true,
              )
              expect(restore.mock.requests.some((row) => row.method === "DELETE")).toBe(false)
              expect(OpenRouterBatchStore.list().length).toBe(0)
            } finally {
              restore.restore()
            }
          }),
        { git: true, config: (url) => openRouterProviderConfig(url) },
      ),
    45_000,
  )

  shared.instance(
    "cancel keeps completed batch results detached and sweep backfills them",
    () =>
      provideTmpdirServer(
        ({ dir, llm }) =>
          Effect.gen(function* () {
            const ctx = yield* InstanceRef
            if (!ctx) return yield* Effect.die(new Error("missing instance"))
            const timeline: Timeline = {
              statuses: [
                { status: "in_progress", results: null, delayMs: 100 },
                {
                  status: "completed",
                  results: [
                    {
                      custom_id: "kilo-placeholder",
                      response: {
                        status_code: 200,
                        body: { choices: [{ finish_reason: "stop", message: { content: "preserved result" } }] },
                      },
                    },
                  ],
                },
              ],
              cancel: {
                body: {
                  status: "completed",
                  results: [
                    {
                      custom_id: "kilo-placeholder",
                      response: {
                        status_code: 200,
                        body: { choices: [{ finish_reason: "stop", message: { content: "preserved result" } }] },
                      },
                    },
                  ],
                },
              },
            }
            const restore = installBatchMock(timeline)
            try {
              const prompt = yield* SessionPrompt.Service
              const sessions = yield* Session.Service
              const chat = yield* sessions.create({ title: "cancel keep result" })
              const run = yield* prompt
                .prompt({
                  sessionID: chat.id,
                  agent: "chat",
                  model: openRouterBatchModel,
                  parts: [{ type: "text", text: "cancel before completion" }],
                })
                .pipe(Effect.forkChild({ startImmediately: true }))
              yield* pollWithTimeout(
                Effect.sync(() => (restore.mock.posts.length === 1 ? true : undefined)),
                "batch not posted",
              )
              const posted = restore.mock.posts[0] as {
                requests?: Array<{ custom_id?: string }>
              }
              const customId = posted.requests?.[0]?.custom_id
              expect(customId).toBeTruthy()
              const userMessageID = customId!.slice("kilo-".length)
              const delayed = timeline.statuses.at(1)?.results?.at(0)
              if (delayed) delayed.custom_id = customId!
              const body = timeline.cancel?.body
              if (body && typeof body === "object") {
                const cancelled = (body as { results?: Array<{ custom_id: string }> }).results?.at(0)
                if (cancelled) cancelled.custom_id = customId!
              }

              yield* Effect.promise(() => instanceContext.provide(ctx, () => OpenRouterBatchActive.cancelTurn(chat.id)))
              yield* Fiber.interrupt(run).pipe(Effect.ignore)
              expect(restore.mock.cancels.length).toBe(1)
              expect(OpenRouterBatchStore.byCustom(customId!)?.detached).toBe(true)

              yield* Effect.promise(() =>
                instanceContext.provide(ctx, () => sweepPending({ fetch: restore.mock.fetch })),
              )
              expect(OpenRouterBatchStore.byCustom(customId!)).toBeUndefined()
              const messages = yield* sessions.messages({ sessionID: chat.id })
              const assistant = messages.find(
                (message) => message.info.role === "assistant" && message.info.parentID === userMessageID,
              )
              const text = assistant?.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
              expect(text).toContain("preserved result")
            } finally {
              restore.restore()
            }
          }),
        { git: true, config: (url) => openRouterProviderConfig(url) },
      ),
    45_000,
  )

  test("HL-6 no duplicate POST when store row exists for same turn", async () => {
    const restore = installBatchMock({
      statuses: [
        {
          status: "completed" as const,
          results: [
            {
              custom_id: "kilo-msg_dup",
              response: {
                status_code: 200,
                body: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] },
              },
            },
          ],
        },
      ],
    })
    try {
      const { OpenRouterBatchTransport } = await import("@/kilocode/openrouter/batch-transport")
      const { SessionID, MessageID } = await import("@/session/schema")
      const sid = SessionID.make("ses_dup")
      const uid = MessageID.make("msg_dup")
      OpenRouterBatchStore.upsert({
        batchId: "batch_x",
        customId: `kilo-${uid}`,
        sessionID: sid,
        userMessageID: uid,
        model: "anthropic/claude-haiku-5.5-batch",
        providerID: "openrouter",
        createdAt: new Date().toISOString(),
      })
      const stream = OpenRouterBatchTransport.stream({
        sessionID: sid,
        userMessageID: uid,
        model: {
          providerID: "openrouter",
          api: { id: "anthropic/claude-haiku-5.5-batch" },
          openrouterBatch: true,
        } as never,
        auth: { type: "api", key: "sk-test" },
        prepared: {
          system: [],
          messages: [{ role: "user", content: "hi" }],
          tools: {},
          params: { options: {} },
          messageTransformOptions: {},
          headers: {},
        },
        abort: new AbortController().signal,
        fetch: restore.mock.fetch,
      })
      await Effect.runPromise(Stream.runCollect(stream))
      expect(restore.mock.posts.length).toBe(0)
      OpenRouterBatchStore.clear(`kilo-${uid}`)
    } finally {
      restore.restore()
    }
  })
})
