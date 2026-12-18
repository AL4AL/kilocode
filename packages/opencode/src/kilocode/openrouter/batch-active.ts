// kilocode_change - new file
import * as Log from "@opencode-ai/core/util/log"
import { Effect } from "effect"
import { Auth } from "@/auth"
import type { SessionID } from "@/session/schema"
import {
  BatchHttpError,
  cancel as cancelBatch,
  get,
  hasResults,
  resultsReady,
  TERMINAL,
  waitUntilGone,
  type BatchInfo,
} from "./batch"
import { clearWaitingBatch, setCancellingBatch } from "./batch-status"
import { resolveOpenRouterKey } from "./batch-transport"
import { OpenRouterBatchStore } from "./batch-store"

const log = Log.create({ service: "openrouter.batch-active" })

type Active = {
  batchId: string
  customId: string
  abort: AbortController
  token: string
  fetch?: typeof fetch
}

const active = new Map<SessionID, Active>()

async function tokenFor(providerID: string) {
  try {
    const { AppRuntime } = await import("@/effect/app-runtime")
    const auth = await AppRuntime.runPromise(Auth.Service.pipe(Effect.flatMap((a) => a.get(providerID))))
    return resolveOpenRouterKey({ auth, env: process.env })
  } catch (err) {
    log.warn("batch cancel auth lookup failed", { err })
    return resolveOpenRouterKey({ env: process.env })
  }
}

type Target = {
  batchId: string
  customId: string
  modelId: string
  providerID: string
  token: string
  fetch?: typeof fetch
  abort?: AbortController
}

function targets(sessionID: SessionID): Target[] {
  const rows = new Map<string, Target>()
  const live = active.get(sessionID)
  if (live) {
    const pending = OpenRouterBatchStore.byCustom(live.customId)
    rows.set(live.customId, {
      batchId: live.batchId,
      customId: live.customId,
      modelId: pending?.model ?? "",
      providerID: pending?.providerID ?? "openrouter",
      token: live.token,
      fetch: live.fetch,
      abort: live.abort,
    })
  }
  for (const row of OpenRouterBatchStore.bySession(sessionID)) {
    if (row.detached === true) continue
    if (rows.has(row.customId)) continue
    rows.set(row.customId, {
      batchId: row.batchId,
      customId: row.customId,
      modelId: row.model,
      providerID: row.providerID,
      token: "",
      fetch: undefined,
    })
  }
  return [...rows.values()]
}

const timeoutDefault = 30_000

function timeoutMs() {
  const raw = process.env.KILO_OPENROUTER_BATCH_CANCEL_TIMEOUT_MS
  const n = raw ? Number(raw) : timeoutDefault
  return Number.isFinite(n) && n > 0 ? n : timeoutDefault
}

const abortReason = (signal: AbortSignal) => signal.reason ?? new DOMException("Aborted", "AbortError")

function grace(ms: number) {
  return Math.min(500, Math.max(5, Math.floor(ms / 10)))
}

function wait<T>(signal: AbortSignal, work: Promise<T>) {
  const out = Promise.withResolvers<T>()
  const abort = () => out.reject(abortReason(signal))
  if (signal.aborted) abort()
  else signal.addEventListener("abort", abort, { once: true })
  void work.then(
    (value) => {
      signal.removeEventListener("abort", abort)
      out.resolve(value)
    },
    (err) => {
      signal.removeEventListener("abort", abort)
      out.reject(err)
    },
  )
  return out.promise
}

function cap(work: Promise<unknown>, ms: number) {
  const out = Promise.withResolvers<void>()
  const timer = setTimeout(() => out.resolve(), ms)
  const done = () => {
    clearTimeout(timer)
    out.resolve()
  }
  void work.then(done, done)
  return out.promise
}

function release(sessionID: SessionID, row: Target) {
  const live = active.get(sessionID)
  if (!live) return
  if (live.batchId !== row.batchId && live.customId !== row.customId) return
  active.delete(sessionID)
}

function abandon(sessionID: SessionID, row: Target) {
  row.abort?.abort()
  OpenRouterBatchStore.detach(row.customId)
  release(sessionID, row)
}

async function finish(sessionID: SessionID, row: Target, signal: AbortSignal, ms: number) {
  abandon(sessionID, row)
  const clear = clearWaitingBatch(sessionID, row.customId)
  if (signal.aborted) {
    await cap(clear, grace(ms))
    return
  }
  try {
    await wait(signal, clear)
  } catch (err) {
    log.warn("batch cancel status clear interrupted", {
      batchId: row.batchId,
      customId: row.customId,
      sessionID,
      err,
    })
  }
}

function settle(row: Target, info: BatchInfo) {
  if (!TERMINAL.has(info.status) || !resultsReady(info)) {
    OpenRouterBatchStore.detach(row.customId)
    log.info("batch detached for background recovery", {
      batchId: row.batchId,
      customId: row.customId,
      status: info.status,
    })
    return
  }
  if (hasResults(info)) {
    OpenRouterBatchStore.detach(row.customId)
    log.info("batch results preserved for backfill", {
      batchId: row.batchId,
      customId: row.customId,
      status: info.status,
      results: info.results?.length ?? 0,
    })
    return
  }
  OpenRouterBatchStore.clear(row.customId)
  log.info("cleared terminal batch without results", {
    batchId: row.batchId,
    customId: row.customId,
    status: info.status,
  })
}

async function inspect(row: Target, token: string, signal: AbortSignal) {
  try {
    const info = await get({ token, id: row.batchId, fetch: row.fetch, signal })
    if (signal.aborted) return
    settle(row, info)
  } catch (err) {
    if (signal.aborted) {
      OpenRouterBatchStore.detach(row.customId)
      log.warn("batch cancel inspection aborted; detached", {
        batchId: row.batchId,
        customId: row.customId,
        err,
      })
      return
    }
    if (err instanceof BatchHttpError) {
      if (err.status === 404 || err.status === 410) {
        OpenRouterBatchStore.clear(row.customId)
        log.info("batch cancel verified gone", {
          batchId: row.batchId,
          customId: row.customId,
          status: err.status,
        })
        return
      }
      if (err.status === 402) {
        OpenRouterBatchStore.clear(row.customId)
        log.warn("batch cancel inspection fatal", {
          batchId: row.batchId,
          customId: row.customId,
          status: err.status,
          err,
        })
        return
      }
    }
    OpenRouterBatchStore.detach(row.customId)
    log.warn("batch cancel inspection failed; detached", {
      batchId: row.batchId,
      customId: row.customId,
      err,
    })
  }
}

async function attempt(row: Target, token: string, signal: AbortSignal) {
  try {
    const res = await cancelBatch({ token, id: row.batchId, fetch: row.fetch, signal })
    if (signal.aborted) throw abortReason(signal)
    if (!res) {
      OpenRouterBatchStore.clear(row.customId)
      log.info("batch cancel confirmed gone", { batchId: row.batchId, customId: row.customId })
      return
    }
    log.info("batch cancel response", { batchId: row.batchId, customId: row.customId, status: res.status })
    if (TERMINAL.has(res.status) && resultsReady(res)) {
      settle(row, res)
      return
    }
    const final = await waitUntilGone({ token, id: row.batchId, fetch: row.fetch, signal })
    if (signal.aborted) throw abortReason(signal)
    if (!final) {
      OpenRouterBatchStore.clear(row.customId)
      log.info("batch cancel confirmed gone", { batchId: row.batchId, customId: row.customId })
      return
    }
    settle(row, final)
  } catch (err) {
    if (signal.aborted) throw err
    if (err instanceof BatchHttpError) {
      log.warn("batch cancel request rejected", {
        batchId: row.batchId,
        customId: row.customId,
        status: err.status,
        err,
      })
      if (err.status === 402 || err.status === 404 || err.status === 410) {
        OpenRouterBatchStore.clear(row.customId)
        return
      }
      await inspect(row, token, signal)
      return
    }
    log.warn("batch cancel request failed; inspecting", {
      batchId: row.batchId,
      customId: row.customId,
      err,
    })
    await inspect(row, token, signal)
  }
}

export namespace OpenRouterBatchActive {
  export function set(sessionID: SessionID, row: Active) {
    active.set(sessionID, row)
  }

  export function get(sessionID: SessionID) {
    return active.get(sessionID)
  }

  export function clear(sessionID: SessionID, batchId?: string) {
    const current = active.get(sessionID)
    if (!current) return
    if (batchId && current.batchId !== batchId) return
    active.delete(sessionID)
  }

  export async function cancelTurn(sessionID: SessionID) {
    const list = targets(sessionID)
    if (list.length === 0) return false

    const ctrl = new AbortController()
    const ms = timeoutMs()
    const timer = setTimeout(() => {
      ctrl.abort(new DOMException("Batch cancel verification timed out", "TimeoutError"))
    }, ms)
    const skipped: Target[] = []
    try {
      for (const row of list) {
        if (ctrl.signal.aborted) {
          skipped.push(row)
          log.warn("batch cancel skipped after deadline; detached", {
            batchId: row.batchId,
            customId: row.customId,
            sessionID,
          })
          continue
        }
        row.abort?.abort()
        try {
          await wait(
            ctrl.signal,
            setCancellingBatch({
              sessionID,
              batchId: row.batchId,
              customId: row.customId,
              modelId: row.modelId,
            }),
          )
          const token = row.token || (await wait(ctrl.signal, tokenFor(row.providerID)))
          if (!token) {
            log.warn("batch cancel missing token; detached for recovery", {
              batchId: row.batchId,
              customId: row.customId,
              sessionID,
            })
          } else {
            await wait(ctrl.signal, attempt(row, token, ctrl.signal))
          }
        } catch (err) {
          log.warn(
            ctrl.signal.aborted
              ? "batch cancel deadline reached; detached"
              : "batch cancel verification failed; detached",
            {
              batchId: row.batchId,
              customId: row.customId,
              sessionID,
              timeoutMs: ms,
              err,
            },
          )
        }
        await finish(sessionID, row, ctrl.signal, ms)
      }
      if (skipped.length > 0) {
        for (const row of skipped) abandon(sessionID, row)
        const clear = Promise.all(skipped.map((row) => clearWaitingBatch(sessionID, row.customId))).then(
          () => undefined,
        )
        await cap(clear, grace(ms))
      }
    } finally {
      clearTimeout(timer)
      ctrl.abort()
    }
    return true
  }
}
