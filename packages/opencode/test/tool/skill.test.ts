import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Cause, Effect, Exit, Layer } from "effect"
import { afterEach, describe, expect } from "bun:test"
import path from "path"
import type { Permission } from "../../src/permission"
import type { Tool } from "@/tool/tool"
import { SkillTool } from "../../src/tool/skill"
import { ToolRegistry } from "@/tool/registry"
import { ToolJsonSchema } from "@/tool/json-schema"
import { disposeAllInstances, provideTmpdirInstance, TestInstance } from "../fixture/fixture" // kilocode_change
import { SessionID, MessageID, PartID } from "../../src/session/schema" // kilocode_change - PartID for seeded history
import { testEffect } from "../lib/effect"
// kilocode_change start - seeded history for loaded-guard tests
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { SkillLoaded } from "../../src/kilocode/skills/loaded"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
// kilocode_change end

const baseCtx: Omit<Tool.Context, "ask"> = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
}

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(LayerNode.compile(LayerNode.group([ToolRegistry.node, CrossSpawnSpawner.node, Ripgrep.node])))

// kilocode_change - skip on windows: address windows ci failures #9496
const unix = process.platform !== "win32" ? it.instance : it.instance.skip

describe("tool.skill", () => {
  unix("execute returns skill content block with files", () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const skill = path.join(dir, ".kilo", "skill", "tool-skill") // kilocode_change
      yield* Effect.promise(() =>
        Bun.write(
          path.join(skill, "SKILL.md"),
          `---
name: tool-skill
description: Skill for tool tests.
---

# Tool Skill

Use this skill.
`,
        ),
      )
      yield* Effect.promise(() => Bun.write(path.join(skill, "scripts", "demo.txt"), "demo"))

      const home = process.env.KILO_TEST_HOME
      process.env.KILO_TEST_HOME = dir
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.env.KILO_TEST_HOME = home
        }),
      )

      const registry = yield* ToolRegistry.Service
      const agent = { name: "build", mode: "primary" as const, permission: [], options: {} }
      const tool = (yield* registry.tools({
        providerID: "opencode" as any,
        modelID: "gpt-5" as any,
        agent,
      })).find((tool) => tool.id === SkillTool.id)
      if (!tool) throw new Error("Skill tool not found")

      expect(tool.description).not.toContain("tool-skill")
      expect(tool.description).not.toContain("Skill for tool tests.")
      expect(tool.description).not.toContain("# Tool Skill")
      expect(tool.description).toContain("skills listed in the system prompt")
      expect(ToolJsonSchema.fromTool(tool)).toMatchObject({
        type: "object",
        properties: {
          name: { type: "string", description: "The name of the skill from available_skills" },
        },
        required: ["name"],
      })

      const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
      const ctx: Tool.Context = {
        ...baseCtx,
        ask: (req) =>
          Effect.sync(() => {
            requests.push(req)
          }),
      }

      const result = yield* tool.execute({ name: "tool-skill" }, ctx)
      const file = path.resolve(skill, "scripts", "demo.txt")

      expect(requests.length).toBe(1)
      expect(requests[0].permission).toBe("skill")
      expect(requests[0].patterns).toContain("tool-skill")
      expect(requests[0].always).toContain("tool-skill")
      expect(result.metadata.dir).toBe(skill)
      expect(result.output).toContain(`<skill_content name="tool-skill">`)
      expect(result.output).toContain("Use this skill.")
      expect(result.output).toContain(`Base directory for this skill: ${skill}`)
      expect(result.output).toContain(`<file>${file}</file>`)
    }),
  )

  it.instance("execute preserves not found message", () =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const home = process.env.KILO_TEST_HOME
      process.env.KILO_TEST_HOME = dir
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.env.KILO_TEST_HOME = home
        }),
      )

      const registry = yield* ToolRegistry.Service
      const agent = { name: "build", mode: "primary" as const, permission: [], options: {} }
      const tool = (yield* registry.tools({
        providerID: "opencode" as any,
        modelID: "gpt-5" as any,
        agent,
      })).find((tool) => tool.id === SkillTool.id)
      if (!tool) throw new Error("Skill tool not found")

      const exit = yield* tool
        .execute(
          { name: "missing-skill" },
          {
            ...baseCtx,
            ask: () => Effect.void,
          },
        )
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause)
        expect(error).toBeInstanceOf(Error)
        if (error instanceof Error) expect(error.message).toContain('Skill "missing-skill" not found.')
      }
    }),
  )

  // kilocode_change start
  it.live("built-in kilo-config keeps rendered shell examples inert", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const home = process.env.KILO_TEST_HOME
          process.env.KILO_TEST_HOME = dir
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              process.env.KILO_TEST_HOME = home
            }),
          )

          const registry = yield* ToolRegistry.Service
          const agent = { name: "build", mode: "primary" as const, permission: [], options: {} }
          const tool = (yield* registry.tools({
            providerID: "opencode" as any,
            modelID: "gpt-5" as any,
            agent,
          })).find((t) => t.id === SkillTool.id)
          if (!tool) throw new Error("Skill tool not found")

          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const ctx: Tool.Context = {
            ...baseCtx,
            ask: (req) =>
              Effect.sync(() => {
                requests.push(req)
              }),
          }

          const result = yield* tool.execute({ name: "kilo-config" }, ctx)

          expect(result.metadata.dir).toBe("builtin")
          expect(result.output).toContain("Finding a named command")
          expect(result.output).toContain("~/.config/kilo/")
          expect(result.output).toContain("~/.kilocode/")
          expect(result.output).toContain("**/command/")
          expect(result.output).toContain("explicit search")
          expect(result.output).toContain("`` !`cmd` ``")
          expect(result.output).not.toContain("[skill shell command failed]")
          expect(requests.map((request) => request.permission)).toEqual(["skill"])
        }),
      { git: true },
    ),
  )
  // kilocode_change end

  // kilocode_change start - already-loaded guard coverage
  const model = { providerID: ProviderV2.ID.make("opencode"), modelID: ModelV2.ID.make("gpt-5") }

  function user(
    n: number,
    text: string,
    created: number,
    sessionID: SessionID = baseCtx.sessionID,
  ): SessionV1.WithParts {
    return {
      info: {
        id: MessageID.make(`msg_${n}`),
        sessionID,
        role: "user",
        time: { created },
        agent: "build",
        model,
      },
      parts: [
        {
          id: PartID.make(`prt_${n}`),
          sessionID,
          messageID: MessageID.make(`msg_${n}`),
          type: "text",
          text,
        },
      ],
    }
  }

  function loaded(
    n: number,
    created: number,
    output: string,
    opts?: { tool?: string; title?: string; error?: SessionV1.Assistant["error"] },
  ): SessionV1.WithParts {
    return {
      info: {
        id: MessageID.make(`msg_${n}`),
        sessionID: baseCtx.sessionID,
        role: "assistant",
        parentID: MessageID.make(`msg_${n - 1}`),
        modelID: model.modelID,
        providerID: model.providerID,
        mode: "build",
        agent: "build",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created },
        ...(opts?.error ? { error: opts.error } : {}),
      },
      parts: [
        {
          id: PartID.make(`prt_${n}`),
          sessionID: baseCtx.sessionID,
          messageID: MessageID.make(`msg_${n}`),
          type: "tool",
          callID: `call_${n}`,
          tool: opts?.tool ?? "skill",
          state: {
            status: "completed",
            input: { name: "tool-skill" },
            output,
            title: opts?.title ?? "Loaded skill: tool-skill",
            metadata: { name: "tool-skill", dir: "/skill" },
            time: { start: created, end: created },
          },
        },
      ],
    }
  }

  const run = (messages: SessionV1.WithParts[], opts?: { name?: string; delivered?: string[] }) =>
    Effect.gen(function* () {
      const dir = (yield* TestInstance).directory
      const skill = path.join(dir, ".kilo", "skill", "tool-skill")
      yield* Effect.promise(() =>
        Bun.write(
          path.join(skill, "SKILL.md"),
          `---\nname: tool-skill\ndescription: Skill for tool tests.\n---\n\n# Tool Skill\n\nUse this skill.\n`,
        ),
      )
      const home = process.env.KILO_TEST_HOME
      process.env.KILO_TEST_HOME = dir
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          process.env.KILO_TEST_HOME = home
        }),
      )
      const registry = yield* ToolRegistry.Service
      const agent = { name: "build", mode: "primary" as const, permission: [], options: {} }
      const tool = (yield* registry.tools({
        providerID: "opencode" as any,
        modelID: "gpt-5" as any,
        agent,
      })).find((item) => item.id === SkillTool.id)
      if (!tool) throw new Error("Skill tool not found")
      const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
      const ctx: Tool.Context = {
        ...baseCtx,
        messages,
        ...(opts?.delivered ? { extra: { delivered: new Set(opts.delivered) } } : {}),
        ask: (req) =>
          Effect.sync(() => {
            requests.push(req)
          }),
      }
      const result = yield* tool.execute({ name: opts?.name ?? "tool-skill" }, ctx)
      return { result, requests, skill, tool }
    })

  unix("execute stubs when the request projection delivered the skill", () =>
    Effect.gen(function* () {
      const { result, requests, skill } = yield* run([], { delivered: ["tool-skill"] })
      expect(result.title).toBe("Skill already loaded: tool-skill")
      expect(result.output).toContain(`<skill_content name="tool-skill">`)
      expect(result.output).toContain("already loaded earlier in this conversation")
      expect(result.output).not.toContain("Use this skill.")
      expect(result.metadata.name).toBe("tool-skill")
      expect(result.metadata.dir).toBe(skill)
      expect(requests).toEqual([])
    }),
  )

  unix("execute loads fully when chat text or tool output merely contains the marker", () =>
    Effect.gen(function* () {
      const output = `<skill_content name="tool-skill">\nUse this skill.\n</skill_content>`
      const skill = path.join((yield* TestInstance).directory, ".kilo", "skill", "tool-skill")
      const dir = (yield* TestInstance).directory
      const other = path.join(dir, ".kilo", "skill", "other-skill")
      yield* Effect.promise(() =>
        Bun.write(path.join(other, "SKILL.md"), "---\nname: other-skill\ndescription: other.\n---\n\nQuotes <skill_content name=\"tool-skill\">.\n"),
      )
      const messages = [
        user(1, output, 1),
        loaded(2, 2, output),
        loaded(3, 3, output, { tool: "suggest", title: 'User accepted: /tool-skill' }),
        loaded(4, 4, output, { tool: "read", title: "read" }),
        loaded(5, 5, output, { tool: "skill", title: "Loaded skill: other-skill" }),
      ]
      const { result, requests } = yield* run(messages)
      expect(result.title).toBe("Loaded skill: tool-skill")
      expect(result.output).toContain("Use this skill.")
      expect(requests.length).toBe(1)
      expect(skill).toBeDefined()
    }),
  )

  unix("execute loads fully for a different skill name", () =>
    Effect.gen(function* () {
      const { result, requests } = yield* run([], { delivered: ["other-skill"] })
      expect(result.output).toContain("Use this skill.")
      expect(requests.length).toBe(1)
    }),
  )

  // kilocode_change end
})
