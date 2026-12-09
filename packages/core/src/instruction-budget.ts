// kilocode_change - new file
export * as InstructionBudget from "./instruction-budget"

import { Tiktoken } from "js-tiktoken/lite"
import cl100k from "js-tiktoken/ranks/cl100k_base"

// Warn in the editor before the hard cap, then stop loading the full instruction set.
export const WARN = 8_000
export const HARD = 16_000

let encoder: Tiktoken | undefined
let memo: { text: string; tokens: number } | undefined

const tokenize = () => (encoder ??= new Tiktoken(cl100k))

export const count = (text: string) => {
  if (memo?.text === text) return memo.tokens
  const tokens = tokenize().encode(text, "all", []).length
  memo = { text, tokens }
  return tokens
}

export const over = (text: string) => count(text) > HARD

const remote = (source: string) => /^https?:\/\//.test(source)

export const guide = (sources: readonly string[]) =>
  [
    "Project instructions are not loaded here because they exceed the context budget.",
    sources.some(remote)
      ? "Read the relevant files with the read tool and fetch URLs with webfetch before planning or editing:"
      : "Read the relevant file with the read tool before planning or editing:",
    ...sources.map((source) => `- ${source}`),
  ].join("\n")

export const fit = (text: string, paths: readonly string[]) => (paths.length > 0 && over(text) ? guide(paths) : text)

export const cap = (rules: readonly string[], sources: readonly string[]) =>
  sources.length > 0 && over(rules.join("\n")) ? [guide(sources)] : [...rules]
