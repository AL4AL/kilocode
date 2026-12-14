import { describe, expect, test } from "bun:test"
import { SystemPrompt } from "../../src/session/system"
import { environmentDetails } from "../../src/kilocode/editor-context"
import { KiloSessionPrompt } from "../../src/kilocode/session/prompt"
import { MessageV2 } from "../../src/session/message-v2"
import { SessionID, MessageID, PartID } from "../../src/session/schema"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderTest } from "../fake/provider"
import { patchAgents } from "../../src/kilocode/agent"

import PROMPT_ANTHROPIC from "../../src/session/prompt/anthropic.txt"
import PROMPT_DEFAULT from "../../src/session/prompt/default.txt"
import PROMPT_BEAST from "../../src/session/prompt/beast.txt"
import PROMPT_CODEX from "../../src/session/prompt/codex.txt"
import PROMPT_GEMINI from "../../src/session/prompt/gemini.txt"
import PROMPT_GPT from "../../src/session/prompt/gpt.txt"
import PROMPT_GPT55 from "../../src/session/prompt/kilocode-gpt-5.5.txt"
import PROMPT_LING from "../../src/session/prompt/ling.txt"
import PROMPT_TRINITY from "../../src/session/prompt/trinity.txt"

describe("SystemPrompt.provider", () => {
  describe("model.prompt override", () => {
    test("anthropic prompt is selected when model.prompt is 'anthropic'", () => {
      const model = ProviderTest.model({ prompt: "anthropic" })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_ANTHROPIC])
    })

    test("default prompt is selected when model.prompt is 'anthropic_without_todo'", () => {
      const model = ProviderTest.model({ prompt: "anthropic_without_todo" })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_DEFAULT])
    })

    test("beast prompt is selected when model.prompt is 'beast'", () => {
      const model = ProviderTest.model({ prompt: "beast" })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_BEAST])
    })

    test("codex prompt is selected when model.prompt is 'codex'", () => {
      const model = ProviderTest.model({ prompt: "codex" })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_CODEX])
    })

    test("GPT-5.5 prompt is selected from prompt metadata", () => {
      const model = ProviderTest.model({
        prompt: "gpt55",
        api: { id: "provider-specific-model", url: "https://example.com", npm: "@ai-sdk/openai" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_GPT55])
    })

    test("gemini prompt is selected when model.prompt is 'gemini'", () => {
      const model = ProviderTest.model({ prompt: "gemini" })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_GEMINI])
      expect(PROMPT_GEMINI).toContain("filePath argument")
      expect(PROMPT_GEMINI).not.toContain("file_path argument")
    })

    test("trinity prompt is selected when model.prompt is 'trinity'", () => {
      const model = ProviderTest.model({ prompt: "trinity" })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_TRINITY])
    })

    test("model.prompt takes precedence over model.api.id heuristic", () => {
      // A model whose api.id contains "claude" (which would match anthropic via heuristic)
      // but has prompt set to "beast" — prompt should win
      const model = ProviderTest.model({
        prompt: "beast",
        api: { id: "anthropic/claude-4-opus", url: "https://example.com", npm: "@ai-sdk/anthropic" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_BEAST])
    })

    test("model.api.id heuristic is used when model.prompt is undefined", () => {
      const model = ProviderTest.model({
        prompt: undefined,
        api: { id: "anthropic/claude-4-opus", url: "https://example.com", npm: "@ai-sdk/anthropic" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_ANTHROPIC])
    })

    test("Ling fallback runs after upstream model id heuristics", () => {
      const model = ProviderTest.model({
        prompt: undefined,
        api: { id: "gpt-5-ling", url: "https://example.com", npm: "@ai-sdk/openai" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_GPT])
    })

    test("Ling fallback is selected after upstream heuristics miss", () => {
      const model = ProviderTest.model({
        prompt: undefined,
        api: { id: "ling-2", url: "https://example.com", npm: "@ai-sdk/openai" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_LING])
    })

    test("GPT-5.5 model ids are not prompt-special without metadata", () => {
      const model = ProviderTest.model({
        prompt: undefined,
        api: { id: "gpt-5.5", url: "https://example.com", npm: "@ai-sdk/openai" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_GPT])
    })

    test("codex prompt metadata still wins for GPT-5.5 model ids", () => {
      const model = ProviderTest.model({
        prompt: "codex",
        api: { id: "gpt-5.5", url: "https://example.com", npm: "@ai-sdk/openai" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_CODEX])
    })

    test("older Codex model ids keep the Codex prompt", () => {
      const model = ProviderTest.model({
        prompt: undefined,
        api: { id: "gpt-5.1-codex", url: "https://example.com", npm: "@ai-sdk/openai" },
      })
      const result = SystemPrompt.provider(model)
      expect(result).toEqual([PROMPT_CODEX])
    })
  })
})

describe("Kilo mode prompts", () => {
  test("keeps mode prompts concise and leaves permissions to the tool configuration", () => {
    const agents: Parameters<typeof patchAgents>[0] = {
      build: { name: "build", mode: "primary", permission: [], options: {} },
      plan: { name: "plan", mode: "primary", native: true, permission: [], options: {} },
      explore: { name: "explore", mode: "subagent", permission: [], options: {} },
    }
    patchAgents(agents, [], [], { mcpRules: {}, defaultsPatch: [], board: false }, "/repo", [])

    expect(agents.code.prompt).toBeUndefined()
    expect(agents.ask.prompt).toBe("Answer the user's question using relevant project context.")
    expect(agents.debug.prompt).toContain("Investigate reported issues from evidence.")
    expect(agents.plan.prompt).toContain("concise, actionable plan")
    expect(agents.explore.prompt).toContain("requested files or facts")

    const prompts = [
      agents.ask.prompt,
      agents.debug.prompt,
      agents.plan.prompt,
      agents.explore.prompt,
      agents.orchestrator.prompt,
    ]
    for (const prompt of prompts) {
      expect(prompt).not.toMatch(/permission|read-only|\ballow\b|\bdeny\b|tools?/i)
    }
  })
})

describe("environmentDetails", () => {
  test("includes cwd and worktree in dynamic context", () => {
    const result = environmentDetails({
      directory: "/repo/.kilo/worktrees/feature",
      worktree: "/repo/.kilo/worktrees/feature",
      activeFile: "src/app.ts",
    })

    expect(result).toContain("Working directory: /repo/.kilo/worktrees/feature")
    expect(result).toContain("Workspace root folder: /repo/.kilo/worktrees/feature")
    expect(result).toContain("Active file: src/app.ts")
  })

  test("block is separated from adjacent content with leading blank lines", () => {
    const result = environmentDetails({ activeFile: "src/app.ts" })

    expect(result.startsWith("\n\n<environment_details>")).toBe(true)
    expect(result.endsWith("</environment_details>")).toBe(true)
  })

  test("formats the supplied message time", () => {
    const result = environmentDetails({}, new Date("2026-08-24T12:34:56.123Z"))

    expect(result).toContain("Message time: 2026-08-24T12:34:56Z")
  })

  // kilocode_change start - multi-root folders are listed live, single-folder output is unchanged
  test("lists every workspace folder and marks the primary", () => {
    const result = environmentDetails({ directory: "/repo-a", worktree: "/repo-a" }, new Date("2026-08-24T12:34:56Z"), [
      "/repo-a",
      "/repo-b",
    ])

    expect(result).toContain("Workspace folders (all trusted, opened by the user; related parts of one workspace):")
    expect(result).toContain("  /repo-a (primary)")
    expect(result).toContain("  /repo-b")
    expect(result).toContain("Relative paths and tool defaults resolve in the primary folder")
    expect(result).toContain("Paths outside all listed folders still need permission")
    expect(result).toContain("Configuration and snapshot/undo cover the primary folder only")
  })

  test("a single folder produces byte-identical output to no roots", () => {
    const now = new Date("2026-08-24T12:34:56Z")
    const ctx = { directory: "/repo-a", worktree: "/repo-a", activeFile: "src/app.ts" }

    expect(environmentDetails(ctx, now, ["/repo-a"])).toBe(environmentDetails(ctx, now))
    expect(environmentDetails(ctx, now, [])).toBe(environmentDetails(ctx, now))
  })
  // kilocode_change end
})

describe("KiloSessionPrompt.injectEditorContext", () => {
  const sessionID = SessionID.make("ses_env_sep")
  const providerID = ProviderV2.ID.make("test")

  function userInfo(id: string): MessageV2.User {
    return {
      id,
      sessionID,
      role: "user",
      time: { created: 0 },
      agent: "user",
      model: { providerID, modelID: ModelV2.ID.make("test") },
      tools: {},
      mode: "",
    } as unknown as MessageV2.User
  }

  test("appends the environment details block as its own part, separated from user text", () => {
    const messageID = "m-user"
    const msgs: MessageV2.WithParts[] = [
      {
        info: {
          ...userInfo(messageID),
          editorContext: { activeFile: "src/app.ts" },
        },
        parts: [
          {
            id: PartID.make("prt_p1"),
            sessionID,
            messageID: MessageID.make("msg_m-user"),
            type: "text",
            text: "write this to a file:",
          },
        ] as MessageV2.Part[],
      },
    ]
    const cache: KiloSessionPrompt.EnvCache = {}

    KiloSessionPrompt.injectEditorContext({
      msgs,
      session: { directory: "/repo/session", path: "session" },
      sessionID,
      cache,
    })

    expect(msgs[0].parts).toHaveLength(2)
    const userText = msgs[0].parts[0] as MessageV2.TextPart
    const env = msgs[0].parts[1] as MessageV2.TextPart
    expect(userText.text).toBe("write this to a file:")
    expect(env.type).toBe("text")
    expect(env.synthetic).toBe(true)
    expect(env.text.startsWith("\n\n<environment_details>")).toBe(true)
    expect(env.text).toContain("Active file: src/app.ts")
  })

  // kilocode_change start - live roots reach the injected block without touching the stored message
  test("injects the live workspace folders into the environment block", () => {
    const messageID = "m-user-roots"
    const msgs: MessageV2.WithParts[] = [
      {
        info: {
          ...userInfo(messageID),
          editorContext: { activeFile: "src/app.ts" },
        },
        parts: [
          {
            id: PartID.make("prt_p1"),
            sessionID,
            messageID: MessageID.make("msg_m-user-roots"),
            type: "text",
            text: "fix both folders",
          },
        ] as MessageV2.Part[],
      },
    ]
    const cache: KiloSessionPrompt.EnvCache = {}

    KiloSessionPrompt.injectEditorContext({
      msgs,
      session: { directory: "/repo/session", path: "session" },
      sessionID,
      cache,
      roots: ["/repo/session", "/repo/peer"],
    })

    const env = msgs[0].parts[1] as MessageV2.TextPart
    expect(env.text).toContain("  /repo/session (primary)")
    expect(env.text).toContain("  /repo/peer")
    // The stored message part stays untouched; only the synthetic block carries the folders.
    expect((msgs[0].parts[0] as MessageV2.TextPart).text).toBe("fix both folders")
  })
  // kilocode_change end
})
