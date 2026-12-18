// kilocode_change - new file
import * as Log from "@opencode-ai/core/util/log"
import { Effect } from "effect"
import type { SessionID } from "@/session/schema"

const log = Log.create({ service: "openrouter.batch-status" })

type WaitingInput = {
  sessionID: SessionID
  batchId: string
  customId: string
  modelId: string
  phase?: "polling" | "cancelling"
}

async function waiting(input: WaitingInput) {
  const { AppRuntime } = await import("@/effect/app-runtime")
  const { SessionStatus } = await import("@/session/status")
  await AppRuntime.runPromise(
    SessionStatus.Service.use((status) =>
      status.set(input.sessionID, {
        type: "waiting_batch",
        batchId: input.batchId,
        customId: input.customId,
        modelId: input.modelId,
        phase: input.phase,
      }),
    ),
  )
}

async function idle(sessionID: SessionID, customId?: string) {
  const { AppRuntime } = await import("@/effect/app-runtime")
  const { SessionStatus } = await import("@/session/status")
  await AppRuntime.runPromise(
    SessionStatus.Service.use((status) =>
      Effect.gen(function* () {
        const current = yield* status.get(sessionID)
        if (current.type !== "waiting_batch") return
        if (customId && current.customId !== customId) return
        yield* status.set(sessionID, { type: "idle" })
      }),
    ),
  )
}

async function busy(sessionID: SessionID) {
  const { AppRuntime } = await import("@/effect/app-runtime")
  const { SessionStatus } = await import("@/session/status")
  await AppRuntime.runPromise(SessionStatus.Service.use((status) => status.set(sessionID, { type: "busy" })))
}

export function setWaitingBatch(input: WaitingInput) {
  return waiting({ ...input, phase: input.phase ?? "polling" }).catch((err) =>
    log.warn("set waiting batch status failed", { sessionID: input.sessionID, batchId: input.batchId, err }),
  )
}

export function setCancellingBatch(input: Omit<WaitingInput, "phase">) {
  return waiting({ ...input, phase: "cancelling" }).catch((err) =>
    log.warn("set cancelling batch status failed", { sessionID: input.sessionID, batchId: input.batchId, err }),
  )
}

export function clearWaitingBatch(sessionID: SessionID, customId?: string) {
  return idle(sessionID, customId).catch((err) =>
    log.warn("clear waiting batch status failed", { sessionID, customId, err }),
  )
}

export function setBusyBatch(sessionID: SessionID) {
  return busy(sessionID).catch((err) => log.warn("set busy batch status failed", { sessionID, err }))
}
