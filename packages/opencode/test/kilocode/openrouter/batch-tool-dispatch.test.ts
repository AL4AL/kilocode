import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Stream } from "effect"
import { LLMEvent, Tool as NativeTool } from "@opencode-ai/llm"
import { jsonSchema, type Tool as AiTool } from "ai"
import {
  dispatchToolCalls,
  eventsBeforeStepFinish,
  toolCallsFrom,
  withToolDispatch,
} from "@/kilocode/openrouter/batch-tool-dispatch"

describe("batch tool dispatch", () => {
  test("eventsBeforeStepFinish splits at step-finish", () => {
    const events = [
      LLMEvent.textDelta({ id: "t1", text: "hi" }),
      LLMEvent.toolCall({ id: "tc1", name: "echo", input: { x: 1 } }),
      LLMEvent.stepFinish({ reason: "tool-calls", index: 0, usage: { inputTokens: 1, outputTokens: 1 } }),
    ]
    expect(eventsBeforeStepFinish(events).map((e) => e.type)).toEqual(["text-delta", "tool-call"])
    expect(toolCallsFrom(events)).toHaveLength(1)
  })

  test("dispatchToolCalls runs native tool", async () => {
    const echo = NativeTool.make({
      description: "echo",
      jsonSchema: { type: "object", properties: { x: { type: "number" } } },
      execute: (args: unknown) =>
        Effect.succeed(
          typeof args === "object" && args != null && "x" in args ? `got ${(args as { x: number }).x}` : "bad",
        ),
    })
    const calls = [LLMEvent.toolCall({ id: "tc_echo", name: "echo", input: { x: 2 } })]
    const out = await Effect.runPromise(dispatchToolCalls({ echo }, calls))
    const result = out.find((e) => e.type === "tool-result")
    expect(result?.type).toBe("tool-result")
    if (result?.type !== "tool-result") return
    expect(result.result.type).not.toBe("error")
  })

  test("withToolDispatch emits head before a blocked tool completes", async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const seen: string[] = []
    const slow = {
      description: "slow",
      inputSchema: jsonSchema({ type: "object" }),
      execute: async () => {
        started.resolve()
        await gate.promise
        return { output: "done" }
      },
    } satisfies AiTool
    const events = [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.toolCall({ id: "tc_slow", name: "slow", input: {} }),
      LLMEvent.stepFinish({ reason: "tool-calls", index: 0, usage: { inputTokens: 1, outputTokens: 1 } }),
    ]
    const stream = withToolDispatch(
      Stream.fromIterable(events),
      { slow },
      {
        messages: [],
        abort: new AbortController().signal,
      },
    )
    const run = Effect.gen(function* () {
      const fiber = yield* Stream.runForEach(stream, (event) =>
        Effect.sync(() => {
          seen.push(event.type)
        }),
      ).pipe(Effect.forkChild({ startImmediately: true }))
      yield* Effect.promise(() => started.promise).pipe(Effect.timeout("2 seconds"))
      // The consumer must already hold the head events while the tool is still
      // blocked; buffering them until dispatch ends is what froze the UI.
      expect(seen).toEqual(["step-start", "tool-call"])
      gate.resolve()
      yield* Fiber.join(fiber)
      expect(seen).toEqual(["step-start", "tool-call", "tool-result", "step-finish"])
    })
    // Releasing the gate on every exit path keeps a failed assertion from
    // leaking a fiber blocked inside the tool.
    await Effect.runPromise(run.pipe(Effect.ensuring(Effect.sync(() => gate.resolve()))))
  })
})
