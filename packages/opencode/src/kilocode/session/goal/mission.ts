import { createHash, randomUUID } from "node:crypto"
import { join } from "node:path"
import { Global } from "@opencode-ai/core/global"
import { MissionLedger } from "../../mission-ledger"

export const missionKey = "kilo.mission"
export const missionPrefix = "--mission "
const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex")
export const recovery = "Mission recovery blocked: ledger unavailable or inconsistent with the saved Goal. Start a new Mission or contact support; do not replay interrupted work."

export function missionScope(ctx: { project: { id: string }; worktree: string }, id: string) {
  const scope = { project: ctx.project.id, worktree: ctx.worktree, session: id }
  const run = (token: string) => ({ ...scope, session: `${id}:${token}` })
  const key = (token: string) => {
    const value = run(token)
    return createHash("sha256").update(JSON.stringify([value.project, value.worktree, value.session])).digest("hex")
  }
  function use<T>(fn: (db: MissionLedger) => T) {
    const db = new MissionLedger(join(Global.Path.data, "monster-missions.db"))
    try {
      return fn(db)
    } finally {
      db.close()
    }
  }
  return {
    create(text: string) {
      const token = randomUUID()
      // The original objective already lives in session metadata. Store its digest, not a second copy of user input.
      const digest = fingerprint(text)
      use((db) => db.create(run(token), digest, [{ key: "delivery", kind: "review", fingerprint: digest }]))
      return token
    },
    open(token: unknown, text: string, completed: boolean, resume = false) {
      if (token === undefined) return undefined
      if (typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token)) throw new Error(recovery)
      const id = key(token)
      try {
        use((db) => {
          const state = db.summary(id)
          if (state.objective !== fingerprint(text) || state.complete !== completed) throw new Error("Ledger and Goal metadata disagree")
          if (resume && !completed) db.interrupt(id)
        })
      } catch (cause) {
        throw new Error(recovery, { cause })
      }
      const worker = randomUUID()
      return <T>(fn: (db: MissionLedger, id: string, worker: string) => T) => use((db) => fn(db, id, worker))
    },
    /** Reconcile every running claim for the Mission saved in this session, regardless of worker. */
    fence(token: unknown) {
      if (typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token)) throw new Error(recovery)
      const id = key(token)
      return use((db) => db.interrupt(id))
    },
  }
}

export type Mission = NonNullable<ReturnType<ReturnType<typeof missionScope>["open"]>>
