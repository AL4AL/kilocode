import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"

type Scope = { project: string; worktree: string; session: string }
type Kind = "assertion" | "runtime" | "review"
type Criterion = { key: string; kind: Kind; fingerprint: string }
type Item = { key: string; source: string }
type Claim = { mission: string; key: string; worker: string; generation: number }
type State = "pending" | "running" | "reconcile" | "blocked" | "done"
type Mission = { objective: string; sealed: number; complete: number }

function bounded(value: string, max = 256) {
  if (!value.trim() || value.length > max) throw new Error("Invalid mission field length")
}

// Only pass sanitized objectives and opaque references, never tool output or customer records.
export class MissionLedger {
  private readonly db: Database

  constructor(path: string) {
    this.db = new Database(path, { strict: true })
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS mission (
        id TEXT PRIMARY KEY, objective TEXT NOT NULL, sealed INTEGER NOT NULL DEFAULT 0,
        complete INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS item (
        mission TEXT NOT NULL REFERENCES mission(id), key TEXT NOT NULL, source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', generation INTEGER NOT NULL DEFAULT 0,
        worker TEXT, expires INTEGER, PRIMARY KEY (mission, key)
      );
      CREATE INDEX IF NOT EXISTS item_state ON item(mission, state, key);
      CREATE TABLE IF NOT EXISTS criterion (
        mission TEXT NOT NULL REFERENCES mission(id), key TEXT NOT NULL, kind TEXT NOT NULL,
        fingerprint TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (mission, key)
      );
      CREATE TABLE IF NOT EXISTS evidence (
        mission TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL,
        ref TEXT NOT NULL, PRIMARY KEY (mission, key, revision, kind, ref),
        FOREIGN KEY (mission, key) REFERENCES criterion(mission, key)
      );
      CREATE TABLE IF NOT EXISTS note (
        seq INTEGER PRIMARY KEY, mission TEXT NOT NULL REFERENCES mission(id), kind TEXT NOT NULL, ref TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS note_mission ON note(mission, seq);
    `)
  }

  close() {
    this.db.close()
  }

  private get(id: string) {
    const row = this.db.query<Mission, [string]>("SELECT objective, sealed, complete FROM mission WHERE id=?").get(id)
    if (!row) throw new Error("Unknown mission")
    return row
  }

  private change<T>(id: string, fn: (row: Mission) => T) {
    return this.db.transaction(() => {
      const row = this.get(id)
      if (row.complete) throw new Error("Mission is complete")
      return fn(row)
    }).immediate()
  }

  create(scope: Scope, objective: string, criteria: readonly Criterion[]) {
    for (const field of [scope.project, scope.worktree, scope.session]) bounded(field, 4096)
    bounded(objective, 4096)
    const id = createHash("sha256").update(JSON.stringify([scope.project, scope.worktree, scope.session])).digest("hex")
    this.db.transaction(() => {
      const saved = this.db.query("INSERT OR IGNORE INTO mission(id, objective) VALUES (?, ?)").run(id, objective)
      if (!saved.changes) {
        if (this.get(id).objective !== objective) throw new Error("Mission objective already set")
        const rows = this.db.query<Criterion, [string]>("SELECT key, kind, fingerprint FROM criterion WHERE mission=?").all(id)
        const keys = new Map(criteria.map((entry) => [entry.key, entry.kind]))
        if (keys.size !== criteria.length || rows.length !== keys.size || rows.some((row) => keys.get(row.key) !== row.kind)) {
          throw new Error("Mission criteria already set")
        }
        return
      }
      const insert = this.db.query("INSERT INTO criterion(mission,key,kind,fingerprint) VALUES (?,?,?,?)")
      for (const entry of criteria) {
        bounded(entry.key)
        bounded(entry.fingerprint)
        insert.run(id, entry.key, entry.kind, entry.fingerprint)
      }
    }).immediate()
    return id
  }

  inventory(id: string, items: readonly Item[]) {
    return this.change(id, (row) => {
      if (row.sealed) throw new Error("Inventory is sealed")
      const insert = this.db.query("INSERT OR IGNORE INTO item(mission,key,source) VALUES (?,?,?)")
      const get = this.db.query<{ source: string }, [string, string]>("SELECT source FROM item WHERE mission=? AND key=?")
      return items.reduce((count, item) => {
        bounded(item.key)
        bounded(item.source)
        const saved = insert.run(id, item.key, item.source)
        if (!saved.changes && get.get(id, item.key)?.source !== item.source) throw new Error("Conflicting discovery source")
        return count + saved.changes
      }, 0)
    })
  }

  seal(id: string) {
    this.change(id, () => {
      if (!this.db.query("SELECT 1 FROM item WHERE mission=? LIMIT 1").get(id)) throw new Error("Cannot seal empty Mission inventory")
      this.db.query("UPDATE mission SET sealed=1 WHERE id=?").run(id)
    })
  }

  interrupt(id: string, worker?: string) {
    return this.db.transaction(() => {
      this.get(id)
      return this.db.query(`UPDATE item SET state='reconcile',worker=NULL,expires=NULL
        WHERE mission=? AND state='running' AND (? IS NULL OR worker=?)`).run(id, worker ?? null, worker ?? null).changes
    }).immediate()
  }

  claim(id: string, worker: string, limit: number, ttl: number) {
    bounded(worker)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 || !Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86_400_000) {
      throw new Error("Invalid claim bounds")
    }
    return this.change(id, () => {
      const now = Date.now()
      this.expire(id, now)
      return this.db.query<Claim & { source: string }, [string, number, string, string, number]>(`
        UPDATE item SET state='running',worker=?,expires=?,generation=generation+1
        WHERE mission=? AND key IN (SELECT key FROM item WHERE mission=? AND state='pending' ORDER BY key LIMIT ?)
        RETURNING mission,key,worker,generation,source
      `).all(worker, now + ttl, id, id, limit)
    })
  }

  private expire(id: string, now: number) {
    this.db.query("UPDATE item SET state='reconcile',worker=NULL,expires=NULL WHERE mission=? AND state='running' AND expires<=?").run(id, now)
  }

  settle(id: string, results: readonly (Claim & { state: "done" | "blocked" | "reconcile" })[]) {
    return this.change(id, () => {
      this.expire(id, Date.now())
      const update = this.db.query(`
        UPDATE item SET state=?,worker=NULL,expires=NULL
        WHERE mission=? AND key=? AND state='running' AND worker=? AND generation=?
      `)
      return results.map((result) => result.mission === id && Boolean(update.run(result.state, id, result.key, result.worker, result.generation).changes))
    })
  }

  reconcile(id: string, key: string, generation: number, state: "pending" | "done" | "blocked", ref: string) {
    bounded(ref)
    return this.change(id, () => {
      this.expire(id, Date.now())
      const result = this.db.query(`
        UPDATE item SET state=? WHERE mission=? AND key=? AND generation=? AND state IN ('reconcile','blocked')
          AND (? != 'pending' OR generation < 3)
      `).run(state, id, key, generation, state)
      if (result.changes) this.db.query("INSERT INTO note(mission,kind,ref) VALUES (?,'reconcile',?)").run(id, ref)
      return Boolean(result.changes)
    })
  }

  note(id: string, kind: "checkpoint" | "blocker" | "failed", ref: string) {
    bounded(ref)
    this.change(id, () => this.db.query("INSERT INTO note(mission,kind,ref) VALUES (?,?,?)").run(id, kind, ref))
  }

  verify(id: string, key: string, revision: number, fingerprint: string) {
    bounded(fingerprint)
    return this.change(id, () => this.db.query<{ revision: number }, [string, string, string, string, number]>(`
      UPDATE criterion SET revision=revision+(fingerprint != ?),fingerprint=?
      WHERE mission=? AND key=? AND revision=? RETURNING revision
    `).get(fingerprint, fingerprint, id, key, revision)?.revision)
  }

  evidence(id: string, key: string, revision: number, kind: Kind, ref: string) {
    bounded(ref)
    return this.change(id, () => Boolean(this.db.query(`
      INSERT OR IGNORE INTO evidence(mission,key,revision,kind,ref)
      SELECT mission,key,revision,?,? FROM criterion WHERE mission=? AND key=? AND revision=?
    `).run(kind, ref, id, key, revision).changes))
  }

  private missing(id: string, limit: number) {
    return this.db.query<Criterion & { revision: number }, [string, number]>(`
      SELECT key,kind,fingerprint,revision FROM criterion c WHERE mission=? AND NOT EXISTS (
        SELECT 1 FROM evidence e WHERE e.mission=c.mission AND e.key=c.key AND e.revision=c.revision AND e.kind=c.kind
      ) ORDER BY key LIMIT ?
    `).all(id, limit)
  }

  complete(id: string) {
    return this.db.transaction(() => {
      const row = this.get(id)
      if (!row.sealed || this.missing(id, 1).length) return false
      if (!this.db.query("SELECT 1 FROM item WHERE mission=? LIMIT 1").get(id)) return false
      if (!this.db.query("SELECT 1 FROM criterion WHERE mission=? AND kind IN ('runtime','review') LIMIT 1").get(id)) return false
      if (this.db.query("SELECT 1 FROM item WHERE mission=? AND state!='done' LIMIT 1").get(id)) return false
      if (row.complete) return true
      this.db.query("UPDATE mission SET complete=1 WHERE id=?").run(id)
      return true
    }).immediate()
  }

  summary(id: string, after = "") {
    return this.db.transaction(() => {
      const row = this.get(id)
      this.expire(id, Date.now())
      const rows = this.db.query<{ state: State; count: number }, [string]>(`
        SELECT state,count(*) AS count FROM item WHERE mission=? GROUP BY state
      `).all(id)
      const counts = { pending: 0, running: 0, reconcile: 0, blocked: 0, done: 0 }
      for (const entry of rows) counts[entry.state] = entry.count
      return {
        objective: row.objective,
        sealed: Boolean(row.sealed),
        complete: Boolean(row.complete),
        counts,
        missing: this.missing(id, 10),
        unresolved: this.db.query<{ key: string; state: State; generation: number; source: string }, [string, string]>(`
          SELECT key,state,generation,source FROM item WHERE mission=? AND key>? AND state IN ('blocked','reconcile') ORDER BY key LIMIT 10
        `).all(id, after),
        notes: this.db.query<{ kind: string; ref: string }, [string]>(`
          SELECT kind,ref FROM note WHERE mission=? ORDER BY seq DESC LIMIT 10
        `).all(id),
      }
    }).immediate()
  }
}
