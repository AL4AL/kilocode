import { afterEach, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { Agent } from "@/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap-service"
import { SessionRunState } from "@/session/run-state"
import { SessionStatus } from "@/session/status"
import { SessionDrain } from "@/kilocode/session/drain"
import { Permission } from "@/permission"
import { Provider } from "@/provider/provider"
import { Session } from "@/session/session"
import { SessionPrompt } from "@/session/prompt"
import { Truncate } from "@/tool/truncate"
import { ToolRegistry } from "@/tool/registry"
import { Worktree } from "@/worktree"
import { launch as launchFanout } from "@/kilocode/fanout/run"
import { FanoutStore } from "@/kilocode/fanout/store"
import { disposeAllInstances, provideTmpdirServer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Agent.node,
      BackgroundJob.node,
      Bus.node,
      Config.node,
      RuntimeFlags.node,
      SessionRunState.node,
      SessionStatus.node,
      SessionDrain.node,
      EventV2Bridge.node,
      CrossSpawnSpawner.node,
      Session.node,
      SessionProjector.node,
      Truncate.node,
      Provider.node,
      ToolRegistry.node,
      Database.node,
      Permission.node,
      SessionPrompt.node,
      Worktree.node,
      LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] }),
    ]),
    [[InstanceStore.bootstrapNode, noopBootstrap]],
  ),
)

afterEach(async () => {
  await disposeAllInstances()
})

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

it.live(
  "active fanout launch emits a completion report",
  () =>
    provideTmpdirServer(
      ({ dir, llm }) =>
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const parent = yield* sessions.create({
            title: "Fanout report parent",
            model: { id: ModelV2.ID.make("test-model"), providerID: ProviderV2.ID.make("test") },
          })
          const script = crypto.randomUUID()
          const job = crypto.randomUUID()
          yield* Effect.promise(() =>
            FanoutStore.open({
              id: script,
              parentID: parent.id,
              directory: dir,
              cap: 4,
              agent: "general",
            }),
          )
          yield* Effect.promise(() =>
            FanoutStore.addJob(script, {
              id: job,
              label: "report",
              prompt: "FANOUT_SUCCESS",
              paths: [],
              isolate: false,
              status: "pending",
              attempt: 0,
            }),
          )
          yield* llm.pushMatch(
            ({ body }) => matches(body, "FANOUT_SUCCESS"),
            reply().text("FANOUT_RESULT ok finished").stop(),
          )
          yield* launchFanout({ scriptID: script, jobID: job })
          const saved = FanoutStore.get(script)
          expect(saved?.jobs.at(0)?.status).toBe("done")
          expect(saved?.inbox).toHaveLength(1)
          expect(saved?.inbox.at(0)).toMatchObject({ jobID: job, status: "done" })
          expect(saved?.inbox.at(0)?.text).toContain("fanout-report:")
        }),
      { config },
    ),
  30000,
)
