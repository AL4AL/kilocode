// kilocode_change - new file
import { Usage, type LLMEvent } from "@opencode-ai/llm"
import type { BatchResultItem } from "./batch"

const blockId = () => `batch_${Math.random().toString(36).slice(2, 10)}`

type ReasoningDetail = {
  type?: string
  text?: string | null
  summary?: string | null
  data?: string | null
  signature?: string | null
  format?: string | null
  index?: number
  id?: string | null
}

type ChatCompletion = {
  provider?: string
  model?: string
  choices?: Array<{
    finish_reason?: string
    message?: {
      content?: string | null
      tool_calls?: Array<{ id: string; type?: string; function?: { name: string; arguments: string } }>
      reasoning?: string
      reasoning_details?: ReasoningDetail[]
      refusal?: string | null
    }
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
    completion_tokens_details?: { reasoning_tokens?: number }
    cost?: number
    cost_details?: { upstream_inference_cost?: number }
  }
}

function providerMetadata(body: ChatCompletion | undefined) {
  const openrouter: Record<string, unknown> = {}
  if (body?.usage) {
    const usage = body.usage
    if (usage.cost != null || usage.cost_details != null) {
      openrouter.usage = {
        cost: usage.cost,
        costDetails: usage.cost_details
          ? { upstreamInferenceCost: usage.cost_details.upstream_inference_cost }
          : undefined,
      }
    }
  }
  const choice = body?.choices?.[0]
  const details = choice?.message?.reasoning_details
  if (Array.isArray(details) && details.length > 0) openrouter.reasoning_details = details
  const refusal = choice?.message?.refusal
  if (typeof refusal === "string" && refusal.length > 0) openrouter.refusal = refusal
  if (Object.keys(openrouter).length === 0) return undefined
  return { openrouter }
}

function reasoningText(message: NonNullable<NonNullable<ChatCompletion["choices"]>[number]["message"]>) {
  if (typeof message.reasoning === "string" && message.reasoning.length > 0) return message.reasoning
  const rows = message.reasoning_details
  if (!Array.isArray(rows)) return ""
  return rows
    .map((row) => {
      if (row.type === "reasoning.summary") return typeof row.summary === "string" ? row.summary : ""
      if (row.type === "reasoning.text") return typeof row.text === "string" ? row.text : ""
      return ""
    })
    .filter((text) => text.length > 0)
    .join("\n\n")
}

function parseBody(raw: unknown): ChatCompletion | undefined {
  if (raw == null) return undefined
  if (typeof raw === "object") return raw as ChatCompletion
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as ChatCompletion
    } catch {
      return undefined
    }
  }
  return undefined
}

function bodyError(body: ChatCompletion | undefined): string | undefined {
  if (body == null || typeof body !== "object") return undefined
  const raw = (body as { error?: { message?: string; code?: string } }).error
  if (typeof raw?.message === "string" && raw.message.length > 0) return raw.message
  return undefined
}

export function fromResult(item: BatchResultItem | undefined): LLMEvent[] {
  if (item == null) throw new Error("Batch completed without result item")
  if (item.error?.message) throw new Error(item.error.message)
  const status = item.response?.status_code
  if (status != null && status >= 400) {
    throw new Error(`Batch item failed (${status})`)
  }
  const body = parseBody(item.response?.body)
  if (!body?.choices?.length) {
    const upstream = bodyError(body)
    throw new Error(
      upstream ??
        "Batch completed without chat completion body (OpenRouter job finished; upstream provider returned no completion)",
    )
  }

  const choice = body.choices[0]!
  const message = choice.message ?? {}
  const events: LLMEvent[] = [{ type: "step-start", index: 0 }]
  const refusal = typeof message.refusal === "string" && message.refusal.length > 0 ? message.refusal : undefined

  const thought = reasoningText(message)
  if (thought.length > 0) {
    const rid = blockId()
    events.push({ type: "reasoning-start", id: rid })
    events.push({ type: "reasoning-delta", id: rid, text: thought })
    events.push({ type: "reasoning-end", id: rid })
  }

  // OpenRouter puts Anthropic's refusal explanation in `message.refusal`; show
  // it in place of a missing content body so the turn is not silently empty.
  const content = typeof message.content === "string" ? message.content : ""
  const text = content.length > 0 ? content : (refusal ?? "")
  if (text.length > 0) {
    const tid = blockId()
    events.push({ type: "text-start", id: tid })
    events.push({ type: "text-delta", id: tid, text })
    events.push({ type: "text-end", id: tid })
  }

  const calls = message.tool_calls ?? []
  for (const call of calls) {
    const name = call.function?.name ?? ""
    let args: unknown = call.function?.arguments ?? "{}"
    if (typeof args === "string") {
      try {
        args = JSON.parse(args)
      } catch {
        args = {}
      }
    }
    events.push({
      type: "tool-call",
      id: call.id,
      name,
      input: args,
    })
  }

  // OpenRouter normalizes Anthropic's stop_reason "refusal" to content_filter.
  // Treat a provider refusal as a refusal, not a moderation filter: it is a
  // successful response where the model declined to answer. A reported
  // `message.refusal` is authoritative even if the finish reason says "stop".
  const filtered = choice.finish_reason === "content_filter"
  const declined =
    refusal != null || (filtered && /anthropic|claude/i.test(`${body.provider ?? ""} ${body.model ?? ""}`))
  const reason =
    choice.finish_reason === "length"
      ? "length"
      : choice.finish_reason === "tool_calls"
        ? "tool-calls"
        : declined
          ? "refusal"
          : filtered
            ? "content-filter"
            : "stop"

  const usage =
    body.usage?.prompt_tokens != null || body.usage?.completion_tokens != null
      ? Usage.from({
          inputTokens: body.usage?.prompt_tokens,
          outputTokens: body.usage?.completion_tokens,
          totalTokens: body.usage?.total_tokens,
          // OpenRouter counts cached/reasoning inside the prompt/completion
          // totals; getUsage subtracts them back out, so carry them separately.
          cacheReadInputTokens: body.usage?.prompt_tokens_details?.cached_tokens,
          reasoningTokens: body.usage?.completion_tokens_details?.reasoning_tokens,
        })
      : undefined
  const meta = providerMetadata(body)

  events.push({ type: "step-finish", index: 0, reason, usage, providerMetadata: meta })
  events.push({ type: "finish", reason, usage, providerMetadata: meta })
  return events
}
