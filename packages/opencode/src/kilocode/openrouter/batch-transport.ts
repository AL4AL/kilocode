// kilocode_change - new file
import * as Stream from "effect/Stream"
import * as Log from "@opencode-ai/core/util/log"
import type { LLMEvent } from "@opencode-ai/llm"
import { asSchema, type ModelMessage, type Tool } from "ai"
import { ProviderTransform } from "@/provider/transform"
import type { Auth } from "@/auth"
import type { Provider } from "@/provider/provider"
import type { Prepared } from "@/session/llm/request"
import type { SessionID } from "@/session/schema"
import type { MessageID } from "@/session/schema"
import { batchFailureMessage, create, hasResults, isFatalHttpError, poll, type BatchStatus } from "./batch"
import { fromResult } from "./batch-completion"
import { OpenRouterBatchActive } from "./batch-active"
import { OpenRouterBatchStore } from "./batch-store"
import { setWaitingBatch, clearWaitingBatch, setBusyBatch } from "./batch-status"
import { normalizeBatchMessages, type BatchReasoningMode } from "./batch-messages"
import { OpenRouterBatchRetry } from "./batch-retry"

const log = Log.create({ service: "openrouter-batch" })

class EndedError extends Error {
  readonly status: BatchStatus
  constructor(status: BatchStatus, message: string) {
    super(message)
    this.name = "EndedError"
    this.status = status
  }
}

type KeyProvider = { key?: string; options?: Record<string, unknown> }

export type BatchStreamInput = {
  sessionID: SessionID
  userMessageID: MessageID
  model: Provider.Model
  auth: Auth.Info | undefined
  provider?: KeyProvider
  prepared: Prepared
  abort: AbortSignal
  fetch?: typeof fetch
}

export function resolveOpenRouterKey(input: {
  auth?: Auth.Info
  provider?: KeyProvider
  env?: Record<string, string | undefined>
}) {
  if (input.auth?.type === "api" && input.auth.key) return input.auth.key
  const opt = input.provider?.options?.apiKey
  if (typeof opt === "string" && opt.trim()) return opt.trim()
  if (typeof input.provider?.key === "string" && input.provider.key.trim()) return input.provider.key.trim()
  return input.env?.OPENROUTER_API_KEY
}

// Gemini rejects several keywords AI SDK-generated schemas commonly carry, so drop or rewrite them only for that family.
const drop = new Set(["$schema", "$defs", "definitions", "additionalProperties", "$ref"])

function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean)
  if (!value || typeof value !== "object") return value
  const rec = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(rec)) {
    if (drop.has(key)) continue
    if (key === "oneOf") continue
    if (key === "const") {
      if (!("enum" in rec)) out.enum = [val]
      continue
    }
    // Property names and literal values are data, not schema keywords, so they must survive verbatim.
    if (
      (key === "properties" || key === "patternProperties") &&
      val &&
      typeof val === "object" &&
      !Array.isArray(val)
    ) {
      out[key] = Object.fromEntries(Object.entries(val).map(([name, sub]) => [name, clean(sub)]))
      continue
    }
    if (key === "enum" || key === "default" || key === "example" || key === "examples") {
      out[key] = val
      continue
    }
    out[key] = clean(val)
  }
  // Rename oneOf to anyOf when anyOf is absent; when anyOf already exists, drop oneOf instead of stacking a rejected keyword on top of an existing constraint.
  if ("oneOf" in rec && !("anyOf" in out)) out.anyOf = clean(rec.oneOf)
  return out
}

// The wire needs the plain JSON Schema inside the AI SDK wrapper, matching the sync path in session/tools.ts.
async function schema(name: string, tool: Tool, google: boolean) {
  if (!tool.inputSchema) return { type: "object" }
  try {
    const resolved = await Promise.resolve(asSchema(tool.inputSchema).jsonSchema)
    if (!resolved || typeof resolved !== "object" || Array.isArray(resolved)) {
      log.warn("batch tool schema is not an object; using fallback", { tool: name })
      return { type: "object" }
    }
    if (google) return clean(resolved)
    return resolved
  } catch (err) {
    log.warn("batch tool schema resolution failed; using fallback", { tool: name, err })
    return { type: "object" }
  }
}

async function completionBody(input: BatchStreamInput, mode: BatchReasoningMode = "preserve") {
  const max = ProviderTransform.maxOutputTokensForRequest({
    model: input.model,
    options: input.prepared.params.options,
    maxOutputTokens: input.prepared.params.maxOutputTokens,
  })
  const wire = ProviderTransform.message(
    input.prepared.messages as ModelMessage[],
    input.model,
    input.prepared.messageTransformOptions ?? {},
  )
  const mid = input.model.api.id.replace(/-batch$/, "").replace(/:batch$/, "")
  const google = mid.startsWith("google/") || mid.includes("gemini")
  const body: Record<string, unknown> = {
    messages: normalizeBatchMessages(wire, mode),
    model: mid,
  }
  if (input.prepared.params.temperature != null) body.temperature = input.prepared.params.temperature
  if (input.prepared.params.topP != null) body.top_p = input.prepared.params.topP
  if (input.prepared.params.topK != null) body.top_k = input.prepared.params.topK
  if (max != null) body.max_tokens = max
  const tools = await Promise.all(
    Object.entries(input.prepared.tools).map(async ([name, tool]) => ({
      type: "function",
      function: { name, description: tool.description, parameters: await schema(name, tool, google) },
    })),
  )
  if (tools.length > 0) body.tools = tools
  const reasoning = input.prepared.params.options?.reasoning
  if (reasoning && typeof reasoning === "object") body.reasoning = reasoning
  return body
}

async function* runPoll(input: BatchStreamInput, tokenValue: string) {
  const customId = `kilo-${input.userMessageID}`
  const apiModel = input.model.api.id.replace(/-batch$/, "").replace(/:batch$/, "")
  const ctrl = new AbortController()
  const merged = new AbortController()
  const link = () => {
    if (input.abort.aborted) merged.abort(input.abort.reason)
    if (ctrl.signal.aborted) merged.abort()
  }
  input.abort.addEventListener("abort", link, { once: true })
  ctrl.signal.addEventListener("abort", link, { once: true })

  const saved = OpenRouterBatchStore.byCustom(customId)
  if (
    saved &&
    (saved.sessionID !== input.sessionID ||
      saved.userMessageID !== input.userMessageID ||
      saved.providerID !== input.model.providerID)
  ) {
    throw new Error(`Batch store row for ${customId} does not match this turn; refusing duplicate POST`)
  }

  let batchId = saved?.batchId
  try {
    if (!batchId) {
      const mode: BatchReasoningMode = OpenRouterBatchRetry.needsStrip(input.userMessageID) ? "strip" : "preserve"
      const payloadBody = await completionBody(input, mode)
      const created = await create({
        token: tokenValue,
        fetch: input.fetch,
        signal: merged.signal,
        payload: {
          endpoint: "/v1/chat/completions",
          model: apiModel,
          customId,
          body: payloadBody,
        },
      })
      batchId = created.id
      log.info("batch created", { batchId: created.id, customId, model: apiModel })
      OpenRouterBatchStore.upsert({
        batchId: created.id,
        customId,
        sessionID: input.sessionID,
        userMessageID: input.userMessageID,
        model: apiModel,
        providerID: input.model.providerID,
        createdAt: new Date().toISOString(),
      })
    }
    if (saved?.detached) OpenRouterBatchStore.reattach(customId)

    const id = batchId
    OpenRouterBatchActive.set(input.sessionID, {
      batchId: id,
      customId,
      abort: ctrl,
      token: tokenValue,
      fetch: input.fetch,
    })
    await setWaitingBatch({
      sessionID: input.sessionID,
      batchId: id,
      customId,
      modelId: apiModel,
    })

    const final = await poll({
      token: tokenValue,
      id,
      signal: merged.signal,
      fetch: input.fetch,
    })
    OpenRouterBatchActive.clear(input.sessionID, id)
    if (final.status !== "completed" && !hasResults(final)) {
      const fail = batchFailureMessage(final)
      log.warn("batch not completed", {
        batchId: id,
        customId,
        status: final.status,
        error: fail,
      })
      OpenRouterBatchStore.clear(customId)
      await clearWaitingBatch(input.sessionID, customId)
      throw new EndedError(final.status, fail)
    }
    const item = final.results?.find((r) => r.custom_id === customId) ?? final.results?.[0]
    let events
    try {
      events = fromResult(item)
    } catch (err) {
      const fail = err instanceof Error ? err.message : String(err)
      log.warn("batch result unusable; cleared pending row", {
        batchId: id,
        customId,
        status: final.status,
        error: fail,
      })
      OpenRouterBatchStore.clear(customId)
      await clearWaitingBatch(input.sessionID, customId)
      throw new EndedError(final.status, fail)
    }
    for (const event of events) yield event
    OpenRouterBatchRetry.clearStrip(input.userMessageID)
    OpenRouterBatchStore.clear(customId)
    // Downstream tool dispatch is still running and can block for a long time (e.g. a task
    // subagent); stay busy so the composer does not look ready. The prompt processor owns final idle.
    await setBusyBatch(input.sessionID)
  } catch (err) {
    if (OpenRouterBatchRetry.reasoningError(err)) OpenRouterBatchRetry.markStrip(input.userMessageID)
    if (batchId) OpenRouterBatchActive.clear(input.sessionID, batchId)
    if (err instanceof EndedError) throw err
    if (isFatalHttpError(err)) {
      log.warn("batch poll fatal HTTP error", {
        batchId,
        customId,
        status: err.status,
        error: err,
      })
      if (batchId) OpenRouterBatchStore.clear(customId)
      await clearWaitingBatch(input.sessionID, customId)
      throw err
    }
    if (merged.signal.aborted) {
      log.info("batch poll aborted; keeping pending row", {
        batchId,
        customId,
        error: err,
      })
      throw err
    }
    if (!batchId) {
      log.warn("batch start failed", { customId, error: err })
      throw err
    }
    log.warn("batch poll failed; keeping pending row for resume", {
      batchId,
      customId,
      error: err,
    })
    await clearWaitingBatch(input.sessionID, customId)
    throw err
  } finally {
    ctrl.abort()
    input.abort.removeEventListener("abort", link)
    ctrl.signal.removeEventListener("abort", link)
  }
}

export namespace OpenRouterBatchTransport {
  export function stream(input: BatchStreamInput): Stream.Stream<LLMEvent, unknown> {
    const key = resolveOpenRouterKey({ auth: input.auth, provider: input.provider, env: process.env })
    if (!key) return Stream.fail(new Error("OpenRouter API key required for batch models"))
    return Stream.fromAsyncIterable(runPoll(input, key), (e) => (e instanceof Error ? e : new Error(String(e))))
  }
}
