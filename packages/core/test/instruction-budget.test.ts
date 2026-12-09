// kilocode_change - new file
import { describe, expect, test } from "bun:test"
import { InstructionBudget } from "@opencode-ai/core/instruction-budget"

const large = "token ".repeat(20_000)

describe("InstructionBudget", () => {
  test("keeps text below the hard cap", () => {
    const text = "Instructions from: /repo/AGENTS.md\n# Rules"
    expect(InstructionBudget.over(text)).toBe(false)
    expect(InstructionBudget.fit(text, ["/repo/AGENTS.md"])).toBe(text)
  })

  test("replaces oversized text with a read pointer", () => {
    expect(InstructionBudget.over(large)).toBe(true)
    const result = InstructionBudget.fit(large, ["/repo/AGENTS.md", "/repo/packages/core/AGENTS.md"])
    expect(result).toContain("Read the relevant file with the read tool")
    expect(result).toContain("- /repo/AGENTS.md")
    expect(result).toContain("- /repo/packages/core/AGENTS.md")
    expect(result).not.toContain("token token")
  })

  test("points remote instructions at webfetch", () => {
    const result = InstructionBudget.cap([large], ["https://example.com/agents.md"])
    expect(result).toHaveLength(1)
    expect(result[0]).toContain("fetch URLs with webfetch")
    expect(result[0]).toContain("- https://example.com/agents.md")
    expect(result[0]).not.toContain("token token")
  })

  test("caps mixed local and remote instructions together", () => {
    const result = InstructionBudget.cap([large, large], ["/repo/AGENTS.md", "https://example.com/agents.md"])
    expect(result).toHaveLength(1)
    expect(result[0]).toContain("- /repo/AGENTS.md")
    expect(result[0]).toContain("- https://example.com/agents.md")
  })

  test("keeps rules below the hard cap", () => {
    const rules = ["Instructions from: /repo/AGENTS.md\n# Rules"]
    expect(InstructionBudget.cap(rules, ["/repo/AGENTS.md"])).toEqual(rules)
  })

  test("keeps oversized text when there is nothing to read", () => {
    expect(InstructionBudget.fit(large, [])).toBe(large)
    expect(InstructionBudget.cap([large], [])).toEqual([large])
  })
})
