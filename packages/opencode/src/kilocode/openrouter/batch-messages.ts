// kilocode_change - new file
import type { ModelMessage } from "ai"

type Part = {
  type: string
  text?: string
  toolCallId?: string
  toolName?: string
  input?: unknown
  output?: unknown
  providerOptions?: Record<string, unknown>
  providerMetadata?: Record<string, unknown>
}

/**
 * OpenRouter batch chat/completions takes the same message body as the sync
 * endpoint. Reasoning must stay out of `content` (it is a message field), but it
 * should survive a tool loop: `/v1/chat/completions` replays it as `reasoning`
 * (plaintext) or `reasoning_details` (structured, keeps signatures), and the
 * docs require the original block order for tool calls.
 *
 * `strip` is the last-resort fallback after a provider rejects reasoning
 * content (`unsupported 'reasoning' content`); it drops reasoning entirely.
 */
export type BatchReasoningMode = "preserve" | "strip"

type Detail = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object"
}

function text(part: Part) {
  return typeof part.text === "string" ? part.text : ""
}

function row(options: Record<string, unknown>, key: string) {
  const value = options[key]
  return isRecord(value) ? value : undefined
}

/** Signature kept by the live provider on the stored AI SDK reasoning part. */
function signature(part: Part) {
  const options = part.providerOptions ?? {}
  const anthropic = row(options, "anthropic")
  if (typeof anthropic?.signature === "string" && anthropic.signature.length > 0)
    return { signature: anthropic.signature, format: "anthropic-claude-v1" }
  const google = row(options, "google") ?? row(options, "googleVertex") ?? row(options, "vertex")
  const thought = google?.thoughtSignature ?? google?.thought_signature
  if (typeof thought === "string" && thought.length > 0) return { signature: thought, format: "google-gemini-v1" }
  return {}
}

/** Structured blocks captured by the live OpenRouter provider, kept verbatim. */
function provided(part: Part) {
  const meta = part.providerOptions?.openrouter
  if (!isRecord(meta)) return undefined
  const raw = meta.reasoning_details ?? meta.reasoningDetails
  if (!Array.isArray(raw)) return undefined
  const rows = raw.filter(isRecord)
  return rows.length > 0 ? rows : undefined
}

function signed(part: Part): Detail | undefined {
  const sig = signature(part)
  if (sig.signature == null) return undefined
  return { type: "reasoning.text", ...(text(part).length > 0 ? { text: text(part) } : {}), ...sig }
}

/**
 * Reasoning fields for the assistant wire message. Structured blocks are only
 * safe when the provider returned them (or a signature proves they are
 * replayable); otherwise use the plaintext `reasoning` field so OpenRouter can
 * map it for models that only return raw reasoning strings.
 */
function reasoning(parts: Part[]): Record<string, unknown> {
  const thought = parts.filter((part) => part.type === "reasoning")
  if (thought.length === 0) return {}

  const details: Detail[] = []
  for (const part of thought) {
    const sig = signed(part)
    const rows = provided(part) ?? (sig ? [sig] : undefined)
    if (rows == null) {
      details.length = 0
      break
    }
    details.push(...rows)
  }
  if (details.length > 0) return { reasoning_details: details }

  const value = thought
    .map(text)
    .filter((row) => row.length > 0)
    .join("\n\n")
  return value.length > 0 ? { reasoning: value } : {}
}

/** Drop AI SDK-only provider metadata from content parts before they hit the wire. */
function clean(parts: Part[]): Part[] {
  const out: Part[] = []
  for (const part of parts) {
    if (part.type === "text") {
      if (typeof part.text === "string" && part.text.length > 0) out.push({ type: "text", text: part.text })
      continue
    }
    if (part.type !== "image" && part.type !== "file") continue
    const rest = { ...part }
    delete rest.providerOptions
    delete rest.providerMetadata
    out.push(rest)
  }
  return out
}

function args(input: unknown) {
  if (typeof input === "string") return input
  return JSON.stringify(input ?? {})
}

function output(value: unknown) {
  if (value == null) return ""
  if (typeof value === "string") return value
  if (typeof value === "object" && "type" in value && (value as Part).type === "text" && "value" in value)
    return String((value as { value: unknown }).value)
  return JSON.stringify(value)
}

type BatchWire = Record<string, unknown> & { role: string }

export function normalizeBatchMessages(msgs: ModelMessage[], mode: BatchReasoningMode = "preserve"): BatchWire[] {
  const wire: BatchWire[] = []
  for (const msg of msgs) {
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      const parts = msg.content as Part[]
      const calls = parts.filter((p) => p.type === "tool-call")
      const body = parts
        .filter((p) => p.type === "text")
        .map(text)
        .join("\n")
        .trim()
      const thought = mode === "preserve" ? reasoning(parts) : {}
      if (calls.length === 0) {
        if (body.length > 0) wire.push({ role: "assistant", content: body, ...thought })
        continue
      }
      wire.push({
        role: "assistant",
        content: body.length > 0 ? body : null,
        ...thought,
        tool_calls: calls.map((call) => ({
          id: call.toolCallId ?? "",
          type: "function",
          function: {
            name: call.toolName ?? "",
            arguments: args(call.input),
          },
        })),
      })
      continue
    }
    if (msg.role === "tool" && Array.isArray(msg.content)) {
      for (const part of msg.content as Part[]) {
        if (part.type !== "tool-result") continue
        const id = part.toolCallId ?? ""
        if (id.length === 0) continue
        wire.push({
          role: "tool",
          content: output(part.output),
          tool_call_id: id,
        })
      }
      continue
    }
    if (msg.role === "tool" && typeof (msg as unknown as { toolCallId?: string }).toolCallId === "string") {
      const id = (msg as unknown as { toolCallId: string }).toolCallId
      if (id.length === 0) continue
      wire.push({
        role: "tool",
        content: typeof msg.content === "string" ? msg.content : output(msg.content),
        tool_call_id: id,
      })
      continue
    }
    if (Array.isArray(msg.content)) {
      const parts = msg.content as Part[]
      const body = parts
        .filter((p) => p.type === "text")
        .map(text)
        .join("\n")
      if (parts.some((p) => p.type === "tool-call" || p.type === "tool-result")) {
        if (body.length > 0) wire.push({ role: msg.role, content: body })
        continue
      }
      const cleaned = clean(parts)
      if (cleaned.length > 0) wire.push({ role: msg.role, content: cleaned })
      else if (body.length > 0) wire.push({ role: msg.role, content: body })
      continue
    }
    if (typeof msg.content === "string" || msg.content == null) {
      wire.push({ role: msg.role, content: msg.content ?? "" })
      continue
    }
    wire.push({ role: msg.role, content: msg.content } as BatchWire)
  }
  return wire
}
