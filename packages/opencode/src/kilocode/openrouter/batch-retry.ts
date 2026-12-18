// kilocode_change - new file
import type { MessageV2 } from "@/session/message-v2"
import type { SessionID } from "@/session/schema"
import type { MessageID } from "@/session/schema"

const patterns = [
  /unsupported\s+['"]?reasoning['"]?\s+content/i,
  /unsupported\s+['"]?tool-call['"]?\s+content/i,
  /tool messages must include.*tool_call_id/i,
  /preflight failed for batch request/i,
  /unsupported\s+reasoning/i,
  /unsupported\s+tool-call/i,
  /batch item failed/i,
  /openrouter batch/i,
]

// A provider that rejected reasoning content can keep rejecting it for this
// turn. Remember the turn so the next POST strips reasoning once instead of
// failing the same way forever.
const strip = new Set<string>()
const stripMax = 100

function text(error: unknown) {
  if (error == null) return ""
  if (typeof error === "string") return error
  if (typeof error !== "object") return String(error)
  const row = error as { message?: unknown; data?: { message?: unknown } }
  if (typeof row.message === "string") return row.message
  if (row.data && typeof row.data.message === "string") return row.data.message
  return ""
}

export namespace OpenRouterBatchRetry {
  /** Batch validation / item errors that clear with normalized history and a fresh POST. */
  export function retryableError(error: unknown) {
    const msg = text(error)
    if (msg.length === 0) return false
    return patterns.some((re) => re.test(msg))
  }

  /** Only reasoning rejections are safe to fix by dropping reasoning from history. */
  export function reasoningError(error: unknown) {
    const msg = text(error)
    if (msg.length === 0) return false
    return /unsupported\s+['"]?reasoning['"]?\s+content/i.test(msg) || /unsupported\s+reasoning/i.test(msg)
  }

  export function retryableAssistant(assistant: MessageV2.WithParts | undefined) {
    if (!assistant || assistant.info.role !== "assistant") return false
    if (!assistant.info.error) return false
    return retryableError(assistant.info.error)
  }

  export function markStrip(userMessageID: MessageID | undefined) {
    if (!userMessageID) return
    if (strip.size >= stripMax) {
      const oldest = strip.values().next().value
      if (oldest) strip.delete(oldest)
    }
    strip.add(userMessageID)
  }

  export function needsStrip(userMessageID: MessageID) {
    return strip.has(userMessageID)
  }

  export function clearStrip(userMessageID: MessageID) {
    strip.delete(userMessageID)
  }

  export function clearForResume(input: {
    sessionID: SessionID
    assistantMessageID: MessageID
    userMessageID?: MessageID
    error?: unknown
  }) {
    // Pending/aborted/detached rows are resumed by batch transport or the background sweep; manual
    // Continue must keep them so the next run reuses the stored batchId instead of paying twice.
    if (reasoningError(input.error)) markStrip(input.userMessageID)
  }
}
