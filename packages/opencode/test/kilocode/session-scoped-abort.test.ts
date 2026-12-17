import { expect, spyOn } from "bun:test"
import path from "path"
import { Effect, Exit, Fiber, Schema } from "effect"
import { Permission } from "@/permission"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { MemoryService } from "@kilocode/kilo-memory/effect/service"
import { BackgroundJob } from "@/background/job"
import { KiloSessions } from "@/kilo-sessions/kilo-sessions"
import { BackgroundProcess } from "@/kilocode/background-process"
import { FanoutStore } from "@/kilocode/fanout/store"
import { KiloSessionControl } from "@/kilocode/session/control"
import { KiloSessionContinuation } from "@/kilocode/session/continuation"
import { KiloSessionPromptQueue } from "@/kilocode/session/prompt-queue"
import { SessionPrompt } from "@/session/prompt"
import { MessageID, SessionID } from "@/session/schema"
import { Session } from "@/session/session"
import { SessionStatus } from "@/session/status"
import { provideTmpdirServer, TestInstance } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      SessionPrompt.node,
      SessionProjector.node,
      Session.node,
      SessionStatus.node,
      Permission.node,
      BackgroundJob.node,
      Database.node,
      CrossSpawnSpawner.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
      LayerNode.make({ service: MemoryService.Service, layer: MemoryService.layer, deps: [] }),
    ]),
    [[KiloSessions.node, KiloSessions.testLayer]],
  ),
)

it.instance("background tickets stay paused after a later continuation", () =>
  Effect.gen(function* () {
    const control = yield* KiloSessionControl.make
    const id = SessionID.descending()
    yield* control.stop(id, Effect.void)
    const paused = yield* control.begin(id, false)
    expect(paused.running()).toBe(false)
    const resumed = yield* control.begin(id, true, paused)
    expect(resumed.running()).toBe(true)
    expect(paused.running()).toBe(false)
    yield* control.stop(id, Effect.void)
    expect(resumed.running()).toBe(false)
    expect(Exit.isFailure(yield* control.begin(id, true, resumed).pipe(Effect.exit))).toBe(true)
    expect((yield* control.begin(id, false)).running()).toBe(false)
  }),
)

function config(url: string) {
  return {
    model: "test/test-model",
    enabled_providers: ["test"],
    snapshot: false,
    subagent_depth: 3,
    permission: { "*": "allow" as const },
    provider: {
      test: {
        npm: "@ai-sdk/openai-compatible",
        models: { "test-model": { name: "Test", limit: { context: 100000, output: 10000 } } },
        options: { apiKey: "test-key", baseURL: url },
      },
    },
  }
}

function matches(body: Record<string, unknown>, text: string) {
  if (!Array.isArray(body.messages)) return false
  const user = body.messages.findLast((message) => message.role === "user")
  return JSON.stringify(user?.content)?.includes(text) ?? false
}

const start = Effect.fn("ScopedAbortTest.start")(function* (foreground = false) {
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const status = yield* SessionStatus.Service
  const jobs = yield* BackgroundJob.Service
  const llm = yield* TestLLMServer
  const done = Promise.withResolvers<void>()
  const parent = yield* sessions.create({ title: "Scoped stop" })
  yield* llm.pushMatch(
    ({ body }) => matches(body, "PARENT_REQUEST"),
    reply().tool("task", {
      description: "Background work",
      prompt: "CHILD_REQUEST",
      subagent_type: "general",
      background: true,
    }),
    foreground
      ? reply().tool("task", {
          description: "Foreground work",
          prompt: "FOREGROUND_REQUEST",
          subagent_type: "general",
        })
      : reply().hang(),
  )
  yield* llm.pushMatch(
    ({ body }) => matches(body, "CHILD_REQUEST"),
    reply().wait(done.promise).text("RETAINED_CHILD_RESULT").stop(),
  )
  if (foreground) yield* llm.pushMatch(({ body }) => matches(body, "FOREGROUND_REQUEST"), reply().hang())
  const fiber = yield* prompt
    .prompt({
      sessionID: parent.id,
      parts: [{ type: "text", text: "PARENT_REQUEST" }],
    })
    .pipe(Effect.forkScoped)
  yield* awaitWithTimeout(llm.wait(foreground ? 4 : 3), "parent and children did not start", "15 seconds")
  const child = (yield* jobs.list()).find(
    (job) => job.metadata?.parentSessionId === parent.id && job.metadata?.background,
  )
  if (!child) throw new Error("background child not found")
  return { prompt, sessions, status, jobs, llm, parent, child, done, fiber }
})

const delivered = Effect.fn("ScopedAbortTest.delivered")(function* (id: SessionID) {
  const sessions = yield* Session.Service
  return yield* pollWithTimeout(
    sessions
      .messages({ sessionID: id })
      .pipe(
        Effect.map((messages) =>
          messages.some((message) => KiloSessionControl.background(message.parts)) ? messages : undefined,
        ),
      ),
    "background result was not retained",
  )
})

it.live(
  "session stop preserves async work, clears queued prompts, and uses the result on the next prompt",
  () =>
    provideTmpdirServer(
      () =>
        Effect.gen(function* () {
          const run = yield* start()
          expect(() => Schema.decodeUnknownSync(Schema.Json)(run.child.metadata)).not.toThrow()
          const id = MessageID.ascending()
          const queued = yield* run.prompt
            .prompt({
              sessionID: run.parent.id,
              messageID: id,
              parts: [{ type: "text", text: "QUEUED_REQUEST" }],
            })
            .pipe(Effect.forkScoped)
          yield* pollWithTimeout(
            Effect.sync(() => (KiloSessionPromptQueue.snapshot(run.parent.id).includes(id) ? true : undefined)),
            "follow-up was not queued",
          )

          yield* run.prompt.cancel(run.parent.id, "session")
          yield* Effect.all([Fiber.await(run.fiber), Fiber.await(queued)])
          expect((yield* run.status.get(run.parent.id)).type).toBe("idle")
          expect((yield* run.jobs.get(run.child.id))?.status).toBe("running")
          expect((yield* run.status.get(SessionID.make(run.child.id))).type).toBe("busy")
          expect(KiloSessionPromptQueue.snapshot(run.parent.id)).toEqual([])
          const rejected = yield* run.prompt
            .command({ sessionID: run.parent.id, command: "missing-scoped-abort-command", arguments: "" })
            .pipe(Effect.exit)
          expect(Exit.isFailure(rejected)).toBe(true)

          run.done.resolve()
          expect((yield* run.jobs.wait({ id: run.child.id, timeout: 5000 })).info).toMatchObject({
            status: "completed",
            output: "RETAINED_CHILD_RESULT",
          })
          yield* delivered(run.parent.id)
          expect((yield* run.llm.wait(4).pipe(Effect.timeoutOption("100 millis")))._tag).toBe("None")
          expect((yield* run.status.get(run.parent.id)).type).toBe("idle")

          yield* run.llm.text("Result used")
          const result = yield* run.prompt.prompt({
            sessionID: run.parent.id,
            parts: [{ type: "text", text: "Use the retained result" }],
          })
          expect(result.parts.some((part) => part.type === "text" && part.text === "Result used")).toBe(true)
          expect(JSON.stringify((yield* run.llm.inputs).at(-1))).toContain("RETAINED_CHILD_RESULT")
          expect(yield* run.llm.calls).toBe(4)
        }),
      { config },
    ),
  30000,
)

it.live(
  "explicit continuation remains available after a stopped parent's background result arrives",
  () =>
    provideTmpdirServer(
      () =>
        Effect.gen(function* () {
          const run = yield* start()
          yield* run.prompt.cancel(run.parent.id, "session")
          const stopped = yield* Fiber.join(run.fiber)
          run.done.resolve()
          yield* run.jobs.wait({ id: run.child.id, timeout: 5000 })
          const messages = yield* delivered(run.parent.id)
          expect(KiloSessionContinuation.target(messages)).toBe(stopped.info.id)
          yield* run.llm.text("Continued with result")
          const result = yield* run.prompt.loop({ sessionID: run.parent.id, resume: stopped.info.id })
          expect(result.parts.some((part) => part.type === "text" && part.text === "Continued with result")).toBe(true)
          expect(JSON.stringify((yield* run.llm.inputs).at(-1))).toContain("RETAINED_CHILD_RESULT")
          expect(yield* run.llm.calls).toBe(4)
        }),
      { config },
    ),
  30000,
)

for (const scope of [undefined, "tree"] as const) {
  it.live(
    `${scope ?? "default"} stop cancels running background descendants`,
    () =>
      provideTmpdirServer(
        () =>
          Effect.gen(function* () {
            const run = yield* start()
            const child = yield* run.sessions.create({ parentID: SessionID.make(run.child.id), title: "Nested child" })
            yield* run.jobs.start({
              id: child.id,
              type: "task",
              metadata: { parentSessionId: run.child.id, sessionId: child.id, background: true },
              run: Effect.never,
            })
            yield* run.prompt.cancel(run.parent.id, scope)
            yield* Fiber.await(run.fiber)
            expect((yield* run.jobs.get(run.child.id))?.status).toBe("cancelled")
            expect((yield* run.jobs.get(child.id))?.status).toBe("cancelled")
            expect((yield* run.status.get(run.parent.id)).type).toBe("idle")
            expect((yield* run.status.get(SessionID.make(run.child.id))).type).toBe("idle")
            run.done.resolve()
          }),
        { config },
      ),
    30000,
  )
}

function quote(input: string) {
  const value = input.replaceAll("\\", "/")
  if (process.platform === "win32") return `"${value.replaceAll('"', '""')}"`
  return `'${value.replaceAll("'", "'\\''")}'`
}

it.live(
  "session stop cancels foreground child work while its async sibling keeps running",
  () =>
    provideTmpdirServer(
      () =>
        Effect.gen(function* () {
          const run = yield* start(true)
          const foreground = (yield* run.jobs.list()).find(
            (job) => job.metadata?.parentSessionId === run.parent.id && !job.metadata?.background,
          )
          if (!foreground) throw new Error("foreground child not found")
          yield* run.prompt.cancel(run.parent.id, "session")
          yield* Fiber.await(run.fiber)
          expect((yield* run.jobs.get(foreground.id))?.status).toBe("cancelled")
          expect((yield* run.status.get(SessionID.make(foreground.id))).type).toBe("idle")
          expect((yield* run.jobs.get(run.child.id))?.status).toBe("running")
          yield* run.prompt.cancel(run.parent.id)
          run.done.resolve()
        }),
      { config },
    ),
  30000,
)

it.instance(
  "tree stop fails fanout scripts owned by descendants and cancels returned sessions",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const jobs = yield* BackgroundJob.Service
      const status = yield* SessionStatus.Service
      const test = yield* TestInstance
      const root = yield* sessions.create({ title: "Tree root" })
      const child = yield* sessions.create({ parentID: root.id, title: "Tree child" })
      const nested = yield* sessions.create({ parentID: child.id, title: "Nested fanout" })
      const returned = yield* sessions.create({ title: "Returned fanout" })
      const script = crypto.randomUUID()
      const add = (sessionId: SessionID, label: string) =>
        FanoutStore.addJob(script, {
          id: crypto.randomUUID(),
          sessionId,
          label,
          prompt: "work",
          paths: [],
          isolate: false,
          status: "running",
          attempt: 1,
        })
      yield* Effect.promise(() =>
        FanoutStore.open({ id: script, parentID: child.id, directory: test.directory, cap: 4, agent: "general" }),
      )
      yield* Effect.promise(() => add(nested.id, "nested"))
      yield* Effect.promise(() => add(returned.id, "returned"))
      yield* jobs.start({
        id: nested.id,
        type: "task",
        metadata: { parentSessionId: child.id, sessionId: nested.id, background: true },
        run: Effect.never,
      })
      yield* jobs.start({
        id: returned.id,
        type: "task",
        metadata: { sessionId: returned.id, background: true },
        run: Effect.never,
      })
      yield* prompt.cancel(root.id, "tree")
      const saved = FanoutStore.get(script)
      expect(saved?.stopped).toBe(true)
      expect(saved?.jobs.map((job) => [job.status, job.error])).toEqual([
        ["failed", "Stopped"],
        ["failed", "Stopped"],
      ])
      expect((yield* jobs.get(nested.id))?.status).toBe("cancelled")
      expect((yield* jobs.get(returned.id))?.status).toBe("cancelled")
      expect((yield* status.get(nested.id)).type).toBe("idle")
      expect((yield* status.get(returned.id)).type).toBe("idle")
    }),
  30000,
)

it.instance(
  "tree stop catches descendants spawned while cancellation is scanning",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const jobs = yield* BackgroundJob.Service
      const status = yield* SessionStatus.Service
      const test = yield* TestInstance
      const root = yield* sessions.create({ title: "Late root" })
      const child = yield* sessions.create({ parentID: root.id, title: "Early child" })
      const script = crypto.randomUUID()
      let late: SessionID | undefined
      let started = false
      const original = sessions.children
      const spy = spyOn(sessions, "children").mockImplementation((id) =>
        original(id).pipe(
          Effect.tap(() =>
            Effect.suspend(() => {
              if (id !== child.id || started) return Effect.void
              started = true
              return Effect.gen(function* () {
                const spawned = yield* sessions.create({ parentID: root.id, title: "Late child" })
                late = spawned.id
                yield* Effect.promise(() =>
                  FanoutStore.open({
                    id: script,
                    parentID: spawned.id,
                    directory: test.directory,
                    cap: 4,
                    agent: "general",
                  }),
                )
                yield* Effect.promise(() =>
                  FanoutStore.addJob(script, {
                    id: crypto.randomUUID(),
                    sessionId: spawned.id,
                    label: "late",
                    prompt: "late work",
                    paths: [],
                    isolate: false,
                    status: "running",
                    attempt: 1,
                  }),
                )
                yield* jobs.start({
                  id: spawned.id,
                  type: "task",
                  metadata: { sessionId: spawned.id, background: true },
                  run: Effect.never,
                })
              })
            }),
          ),
        ),
      )
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* prompt.cancel(root.id, "tree")
      if (late === undefined) throw new Error("late descendant was not spawned")
      expect(FanoutStore.get(script)?.stopped).toBe(true)
      expect(FanoutStore.get(script)?.jobs.at(0)?.status).toBe("failed")
      expect((yield* jobs.get(late))?.status).toBe("cancelled")
      expect((yield* status.get(late)).type).toBe("idle")
    }),
  30000,
)

it.instance(
  "tree stop terminates inherited child processes by stopping children before parents",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const test = yield* TestInstance
      const root = yield* sessions.create({ title: "Process root" })
      const child = yield* sessions.create({ parentID: root.id, title: "Process child" })
      const file = path.join(test.directory, "inherited-ready.mjs")
      yield* Effect.promise(() => Bun.write(file, 'console.log("ready")\nsetInterval(() => {}, 1000)\n'))
      const info = yield* Effect.promise(() =>
        BackgroundProcess.start({
          sessionID: child.id,
          parentID: root.id,
          command: `${quote(process.execPath)} ${quote(file)}`,
          cwd: test.directory,
          lifetime: "parent",
          ready: { pattern: "ready", timeout: 5_000 },
        }),
      )
      yield* prompt.cancel(root.id, "tree")
      expect(yield* Effect.promise(() => BackgroundProcess.get(info.id))).toBeUndefined()
    }),
  30000,
)

it.instance(
  "tree stop logs background process cleanup failures and still stops the tree",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service
      const root = yield* sessions.create({ title: "Failure root" })
      const child = yield* sessions.create({ parentID: root.id, title: "Failure child" })
      const spy = spyOn(BackgroundProcess, "stopSession").mockImplementation(() =>
        Promise.reject(new Error("stop failed")),
      )
      yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
      yield* prompt.cancel(root.id, "tree")
      expect(spy.mock.calls.map((call) => call[0])).toEqual([child.id, root.id])
      expect((yield* status.get(root.id)).type).toBe("idle")
      expect((yield* status.get(child.id)).type).toBe("idle")
    }),
  30000,
)

it.instance(
  "stopped fanout scripts ignore late patches and reports",
  () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const script = crypto.randomUUID()
      const job = crypto.randomUUID()
      yield* Effect.promise(() =>
        FanoutStore.open({
          id: script,
          parentID: "stopped-parent",
          directory: test.directory,
          cap: 4,
          agent: "general",
        }),
      )
      yield* Effect.promise(() =>
        FanoutStore.addJob(script, {
          id: job,
          label: "late",
          prompt: "late work",
          paths: [],
          isolate: false,
          status: "running",
          attempt: 0,
        }),
      )
      yield* Effect.promise(() => FanoutStore.stopParent("stopped-parent"))
      yield* Effect.promise(() => FanoutStore.patch(script, job, { status: "running", sessionId: "late-child" }))
      yield* Effect.promise(() =>
        FanoutStore.pushReport(script, {
          id: crypto.randomUUID(),
          jobID: job,
          status: "done",
          text: "late report",
          at: Date.now(),
        }),
      )
      const saved = FanoutStore.get(script)
      expect(saved?.stopped).toBe(true)
      expect(saved?.jobs.at(0)).toMatchObject({ status: "failed", error: "Stopped" })
      expect(saved?.jobs.at(0)?.sessionId).toBeUndefined()
      expect(saved?.inbox).toEqual([])
    }),
  30000,
)
