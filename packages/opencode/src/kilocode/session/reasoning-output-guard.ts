// kilocode_change - new file
import type { ModelMessage } from "ai"
import { NamedError } from "@opencode-ai/core/util/error"
import { Schema } from "effect"
import type { Provider } from "@/provider/provider"
import { KiloLLM } from "./llm"
import { KiloSessionOverflow } from "./overflow"

const MIN_ANSWER = 1024

const EFFORT_RESERVE: Record<string, number> = {
  none: 0,
  low: 512,
  medium: 2048,
  high: 4096,
  xhigh: 8192,
  max: 12_000,
}

export const ReasoningOutputBudgetError = NamedError.create(
  "ReasoningOutputBudgetError",
  Schema.Struct({
    message: Schema.String,
    maxOut: Schema.Number,
    thinkingReserve: Schema.Number,
    answerHeadroom: Schema.Number,
  }),
)

function effortReserve(options: Record<string, unknown>, model: Provider.Model) {
  const openrouter = options.openrouter as { reasoning?: { effort?: string } } | undefined
  const configured =
    (openrouter?.reasoning && "effort" in openrouter.reasoning ? openrouter.reasoning.effort : undefined) ??
    (typeof options.reasoningEffort === "string" ? options.reasoningEffort : undefined) ??
    (typeof options.effort === "string" ? options.effort : undefined)
  // Only reserve thinking tokens when the model can reason or the caller asked
  // for a specific effort. A non-reasoning model has no thinking budget, so a
  // small output limit must not be treated as a reasoning-budget failure.
  const effort = configured ?? (model.capabilities?.reasoning === true ? "medium" : "none")
  return EFFORT_RESERVE[effort] ?? EFFORT_RESERVE.medium
}

export function assertSendAllowed(input: {
  model: Provider.Model
  messages: ModelMessage[]
  tools: Record<string, { description?: string; inputSchema?: unknown }>
  configured: number | undefined
  options: Record<string, unknown>
  reported?: number
}) {
  const context = input.model.limit.context
  if (!context || input.configured == null || input.configured <= 0) return

  const usage = KiloSessionOverflow.measure({ messages: input.messages, tools: input.tools })
  const maxOut = KiloLLM.capOutputTokens({
    model: input.model,
    messages: input.messages,
    tools: input.tools,
    configured: input.configured,
    usage,
    reported: input.reported,
  })
  if (maxOut == null) return

  const thinkingReserve = effortReserve(input.options, input.model)
  const answerHeadroom = maxOut - thinkingReserve
  // A model whose whole output limit is below the preferred answer size is not
  // a reasoning-budget failure; only require headroom the model could actually have.
  const minimum = Math.min(MIN_ANSWER, maxOut)
  if (answerHeadroom >= minimum) return

  throw new ReasoningOutputBudgetError({
    message: `Not enough output headroom for this reasoning level (maxOut=${maxOut}, thinkingReserve=${thinkingReserve}, answerHeadroom=${answerHeadroom}). Lower reasoning effort, compact the session, or shorten the prompt.`,
    maxOut,
    thinkingReserve,
    answerHeadroom,
  })
}
