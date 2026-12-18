// kilocode_change - new file
import path from "path"
import * as Log from "@opencode-ai/core/util/log"
import { Global } from "@opencode-ai/core/global"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import type { SessionID } from "@/session/schema"
import type { MessageID } from "@/session/schema"

const log = Log.create({ service: "openrouter.batch-store" })

export type PendingBatch = {
  batchId: string
  customId: string
  sessionID: SessionID
  userMessageID: MessageID
  model: string
  providerID: string
  createdAt: string
  /** Kept for quiet background recovery after cancel verification could not settle the batch. */
  detached?: boolean
}

type StoreFile = {
  pending: PendingBatch[]
}

function file() {
  return path.join(Global.Path.state, "openrouter-batch.json")
}

function read(): StoreFile {
  if (!existsSync(file())) return { pending: [] }
  try {
    const raw = readFileSync(file(), "utf8")
    const data = JSON.parse(raw) as StoreFile
    if (Array.isArray(data.pending)) return data
    log.warn("batch store malformed; starting empty", { file: file() })
  } catch (err) {
    log.warn("batch store unreadable; starting empty", { file: file(), err })
  }
  return { pending: [] }
}

function write(data: StoreFile) {
  mkdirSync(path.dirname(file()), { recursive: true })
  writeFileSync(file(), JSON.stringify(data, null, 2))
}

function set(customId: string, detached: boolean) {
  const data = read()
  const row = data.pending.find((p) => p.customId === customId)
  if (!row) return false
  if (row.detached === detached) return true
  row.detached = detached
  write(data)
  return true
}

export namespace OpenRouterBatchStore {
  export function list() {
    return read().pending
  }

  export function upsert(row: PendingBatch) {
    const data = read()
    const rest = data.pending.filter((p) => p.customId !== row.customId && p.batchId !== row.batchId)
    data.pending = [...rest, row]
    write(data)
  }

  export function bySession(sessionID: SessionID) {
    return read().pending.filter((p) => p.sessionID === sessionID)
  }

  export function byCustom(customId: string) {
    return read().pending.find((p) => p.customId === customId)
  }

  export function byBatch(batchId: string) {
    return read().pending.find((p) => p.batchId === batchId)
  }

  export function clear(customId: string) {
    const data = read()
    data.pending = data.pending.filter((p) => p.customId !== customId)
    write(data)
  }

  export function detach(customId: string) {
    return set(customId, true)
  }

  export function reattach(customId: string) {
    return set(customId, false)
  }
}
