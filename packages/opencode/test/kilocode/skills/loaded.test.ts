import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID, PartID, SessionID } from "../../../src/session/schema"
import { MessageV2 } from "../../../src/session/message-v2"
import { SkillLoaded } from "../../../src/kilocode/skills/loaded"

const sessionID = SessionID.make("ses_loaded")
const model = { api: { npm: "test", id: "gpt-5" }, providerID: "opencode", id: "gpt-5" } as any
const meta = { providerID: "opencode", modelID: "gpt-5" } as any

function user(n: number, text: string): SessionV1.WithParts {
  return {
    info: { id: MessageID.make(`msg_${n}`), sessionID, role: "user", time: { created: n }, agent: "build", model: meta },
    parts: [
      { id: PartID.make(`prt_${n}`), sessionID, messageID: MessageID.make(`msg_${n}`), type: "text", text },
    ],
  }
}

function tool(n: number, output: string, error?: SessionV1.Assistant["error"]): SessionV1.WithParts {
  return {
    info: {
      id: MessageID.make(`msg_${n}`),
      sessionID,
      role: "assistant",
      parentID: MessageID.make(`msg_${n - 1}`),
      modelID: meta.modelID,
      providerID: meta.providerID,
      mode: "build",
      agent: "build",
      path: { cwd: "/", root: "/" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: n },
      ...(error ? { error } : {}),
    },
    parts: [
      {
        id: PartID.make(`prt_${n}`),
        sessionID,
        messageID: MessageID.make(`msg_${n}`),
        type: "tool",
        callID: `call_${n}`,
        tool: "skill",
        state: {
          status: "completed",
          input: { name: "tool-skill" },
          output,
          title: "Loaded skill: tool-skill",
          metadata: {},
          time: { start: n, end: n },
        },
      },
    ],
  }
}

describe("SkillLoaded provenance", () => {
  test("records exact delivered user content through projection", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const text = `<skill_content name="tool-skill">\nUse this skill.\n</skill_content>`
        SkillLoaded.record(`${sessionID}/prt_1`, "tool-skill", text)
        const delivered = new Set<string>()
        yield* MessageV2.toModelMessagesEffect([user(1, text)], model, { delivered })
        expect([...delivered]).toEqual(["tool-skill"])
      }),
    ))

  test("fails open when text is edited, truncated, or the turn is dropped", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = `<skill_content name="tool-skill">\n${"Use this skill.\n".repeat(50)}</skill_content>`
        SkillLoaded.record(`${sessionID}/prt_2`, "tool-skill", output)
        const edited = new Set<string>()
        yield* MessageV2.toModelMessagesEffect([user(2, output + " extra")], model, { delivered: edited })
        expect([...edited]).toEqual([])

        SkillLoaded.record(`${sessionID}/msg_3/call_3`, "tool-skill", output)
        const truncated = new Set<string>()
        yield* MessageV2.toModelMessagesEffect([tool(3, output)], model, {
          delivered: truncated,
          toolOutputMaxChars: 20,
        })
        expect([...truncated]).toEqual([])

        SkillLoaded.record(`${sessionID}/msg_4/call_4`, "tool-skill", output)
        const errored = new Set<string>()
        yield* MessageV2.toModelMessagesEffect(
          [tool(4, output, { name: "UnknownError" as any, data: { message: "boom" } } as any)],
          model,
          { delivered: errored },
        )
        expect([...errored]).toEqual([])
      }),
    ))

  test("records exact completed skill tool output through projection", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const output = `<skill_content name="tool-skill">\nUse this skill.\n</skill_content>`
        SkillLoaded.record(`${sessionID}/msg_5/call_5`, "tool-skill", output)
        const delivered = new Set<string>()
        yield* MessageV2.toModelMessagesEffect([tool(5, output)], model, { delivered })
        expect([...delivered]).toEqual(["tool-skill"])
      }),
    ))
})
