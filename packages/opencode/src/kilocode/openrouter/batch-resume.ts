// kilocode_change - new file
import * as Log from "@opencode-ai/core/util/log"
import { Effect } from "effect"
import { Auth } from "@/auth"
import { Provider } from "@/provider/provider"
import {
  batchFailureMessage,
  get,
  hasResults,
  isFatalHttpError,
  poll,
  resultsReady,
  TERMINAL,
  type BatchInfo,
} from "./batch"
import { fromResult } from "./batch-completion"
import { resolveOpenRouterKey } from "./batch-transport"
import { OpenRouterBatchStore, type PendingBatch } from "./batch-store"
import { setWaitingBatch, clearWaitingBatch } from "./batch-status"
import { OpenRouterBatchPostCompletion } from "./batch-post-completion"
import { OpenRouterBatchActive } from "./batch-active"
import { SessionPrompt } from "@/session/prompt"

const log = Log.create({ service: "openrouter.batch-resume" })

const POLL_TICK_MS = 5_000
const polling = new Set<string>()

async function runtime() {
  const { AppRuntime } = await import("@/effect/app-runtime")
  return AppRuntime
}

async function tokenFor(providerID: string) {
  try {
    const app = await runtime()
    const auth = await app.runPromise(Auth.Service.pipe(Effect.flatMap((a) => a.get(providerID))))
    return resolveOpenRouterKey({ auth, env: process.env })
  } catch (err) {
    log.warn("batch resume auth lookup failed", { err })
    return resolveOpenRouterKey({ env: process.env })
  }
}

async function modelFor(row: PendingBatch) {
  try {
    const app = await runtime()
    const providers = await app.runPromise(Provider.Service.pipe(Effect.flatMap((p) => p.list())))
    const provider = providers[row.providerID as keyof typeof providers]
    const mdl = provider?.models[row.model] ?? provider?.models[`${row.model}-batch`]
    if (mdl) return mdl
  } catch (err) {
    log.warn("batch resume model lookup failed", { err })
  }
  return {
    providerID: row.providerID,
    api: { id: row.model, npm: "@openrouter/ai-sdk-provider" },
    openrouterBatch: true,
  } as Provider.Model
}

async function finishCompleted(row: PendingBatch, info: BatchInfo) {
  if (OpenRouterBatchActive.get(row.sessionID)) return
  const item = info.results?.find((r) => r.custom_id === row.customId) ?? info.results?.[0]
  if (!item) {
    OpenRouterBatchStore.clear(row.customId)
    await clearWaitingBatch(row.sessionID, row.customId)
    log.warn("batch resume missing result item; cleared row", { batchId: row.batchId, customId: row.customId })
    return
  }
  let events
  try {
    events = fromResult(item)
  } catch (err) {
    OpenRouterBatchStore.clear(row.customId)
    await clearWaitingBatch(row.sessionID, row.customId)
    log.warn("batch resume upstream result unusable; cleared row", {
      batchId: row.batchId,
      customId: row.customId,
      err,
    })
    return
  }
  const model = await modelFor(row)
  const app = await runtime()
  const outcome = await app.runPromise(
    OpenRouterBatchPostCompletion.run({
      sessionID: row.sessionID,
      userMessageID: row.userMessageID,
      model,
      events,
      customId: row.customId,
      batchId: row.batchId,
    }),
  )
  if (outcome.persisted || outcome.dispatched) {
    OpenRouterBatchStore.clear(row.customId)
    await clearWaitingBatch(row.sessionID, row.customId)
    log.info("batch resume post-completion", {
      batchId: row.batchId,
      sessionID: row.sessionID,
      persisted: outcome.persisted,
      dispatched: outcome.dispatched,
      continued: outcome.continued,
    })
    const sid = row.sessionID
    await app.runPromise(SessionPrompt.Service.pipe(Effect.flatMap((svc) => svc.titleIfDefault(sid)))).catch((err) => {
      log.warn("batch resume title after backfill failed", { sessionID: sid, err })
    })
    return
  }
  log.warn("batch post-completion made no progress", {
    batchId: row.batchId,
    sessionID: row.sessionID,
    skippedReason: outcome.skippedReason,
  })
}

async function pollPending(row: PendingBatch, token: string, opts?: { fetch?: typeof fetch }) {
  await setWaitingBatch({
    sessionID: row.sessionID,
    batchId: row.batchId,
    customId: row.customId,
    modelId: row.model,
  })
  const final = await poll({ token, id: row.batchId, fetch: opts?.fetch }).catch(async (err) => {
    if (isFatalHttpError(err)) {
      OpenRouterBatchStore.clear(row.customId)
      await clearWaitingBatch(row.sessionID, row.customId)
      log.warn("cleared batch row after fatal poll error", {
        batchId: row.batchId,
        customId: row.customId,
        status: err.status,
        err,
      })
      return
    }
    log.warn("batch resume poll interrupted", { batchId: row.batchId, customId: row.customId, err })
  })
  if (!final) return
  if (hasResults(final)) {
    try {
      await finishCompleted(row, final)
    } catch (err) {
      log.warn("batch resume post-completion failed", { batchId: row.batchId, customId: row.customId, err })
    }
    return
  }
  OpenRouterBatchStore.clear(row.customId)
  await clearWaitingBatch(row.sessionID, row.customId)
  log.warn("batch ended without usable results", {
    batchId: row.batchId,
    customId: row.customId,
    status: final.status,
    message: batchFailureMessage(final),
  })
}

function startPoll(row: PendingBatch, token: string, opts?: { fetch?: typeof fetch }) {
  if (OpenRouterBatchActive.get(row.sessionID)) return
  if (polling.has(row.batchId)) return
  polling.add(row.batchId)
  void pollPending(row, token, opts).finally(() => polling.delete(row.batchId))
}

/** Re-register a batch so sweep can backfill after serve restart (no new OpenRouter POST). */
export function trackPending(row: PendingBatch) {
  OpenRouterBatchStore.upsert(row)
  void sweepPending()
}

async function handle(row: PendingBatch, info: BatchInfo, token: string, opts?: { fetch?: typeof fetch }) {
  const detached = row.detached === true
  if (TERMINAL.has(info.status)) {
    if (!resultsReady(info)) {
      if (!detached) startPoll(row, token, opts)
      return
    }
    if (hasResults(info)) {
      await finishCompleted(row, info)
      return
    }
    OpenRouterBatchStore.clear(row.customId)
    await clearWaitingBatch(row.sessionID, row.customId)
    log.info("cleared terminal batch row", {
      batchId: row.batchId,
      customId: row.customId,
      status: info.status,
      detached,
    })
    return
  }
  if (detached) return
  startPoll(row, token, opts)
}

/** Reconcile local pending rows with OpenRouter; start long poll loops for in-flight batches. */
export async function sweepPending(opts?: { fetch?: typeof fetch }) {
  const rows = OpenRouterBatchStore.list()
  if (rows.length === 0) return
  for (const row of rows) {
    const token = await tokenFor(row.providerID)
    if (!token) continue
    const info = await get({ token, id: row.batchId, fetch: opts?.fetch }).catch(async (err) => {
      if (isFatalHttpError(err)) {
        OpenRouterBatchStore.clear(row.customId)
        await clearWaitingBatch(row.sessionID, row.customId)
        log.warn("cleared batch row after fatal HTTP error", {
          batchId: row.batchId,
          customId: row.customId,
          status: err.status,
          err,
        })
        return
      }
      log.warn("batch resume sweep GET failed", {
        batchId: row.batchId,
        customId: row.customId,
        detached: row.detached === true,
        err,
      })
      if (row.detached !== true) startPoll(row, token, opts)
    })
    if (!info) continue
    try {
      await handle(row, info, token, opts)
    } catch (err) {
      log.warn("batch resume post-completion failed", {
        batchId: row.batchId,
        customId: row.customId,
        detached: row.detached === true,
        err,
      })
    }
  }
}

let armed = false

/** While `kilo serve` runs (extension enabled), sweep every 5s and poll until batches finish. */
export function armBatchResumeLoop(opts?: { fetch?: typeof fetch }) {
  if (armed) return
  armed = true
  const tick = () => void sweepPending(opts).catch((err) => log.warn("batch sweep tick failed", { err }))
  tick()
  setInterval(tick, POLL_TICK_MS)
}
