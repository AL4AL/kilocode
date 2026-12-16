import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { MissionLedger } from "../../src/kilocode/mission-ledger"

const scope = { project: "project", worktree: "worktree", session: "session" }

test("separate processes assign each item at most once and persist claims across exit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-"))
  const path = join(dir, "ledger.sqlite")
  const ledger = new MissionLedger(path)
  const id = ledger.create(scope, "Deliver objective", [])
  ledger.inventory(id, Array.from({ length: 1000 }, (_, i) => ({ key: String(i), source: "inventory" })))
  ledger.close()
  try {
    const url = pathToFileURL(join(import.meta.dir, "../../src/kilocode/mission-ledger.ts")).href
    const script = `
      import { MissionLedger } from ${JSON.stringify(url)}
      const [path, id, worker] = process.argv.slice(1)
      const ledger = new MissionLedger(path)
      console.log(JSON.stringify(ledger.claim(id, worker, 500, 60_000).map(row => row.key)))
      ledger.close()
    `
    const batches = await Promise.all(["first", "second"].map(async (worker) => {
      const proc = Bun.spawn([process.execPath, "-e", script, path, id, worker])
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ])
      if (code !== 0) throw new Error(stderr)
      return JSON.parse(stdout) as string[]
    }))
    expect(batches.map((batch) => batch.length)).toEqual([500, 500])
    expect(new Set(batches.flat()).size).toBe(1000)
    const reopened = new MissionLedger(path)
    try {
      expect(reopened.summary(id).counts.running).toBe(1000)
    } finally {
      reopened.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("persists scoped bulk inventory, fenced outcomes, and current evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "mission-"))
  const path = join(dir, "ledger.sqlite")
  const criteria = [{ key: "behavior", kind: "runtime" as const, fingerprint: "first" }]
  const ledger = new MissionLedger(path)
  const peer = new MissionLedger(path)
  try {
    const id = ledger.create(scope, "Deliver objective", criteria)
    expect(() => ledger.seal(id)).toThrow("Cannot seal empty Mission inventory")
    expect(ledger.summary(id).sealed).toBe(false)
    expect(peer.create(scope, "Deliver objective", criteria)).toBe(id)
    expect(peer.create({ ...scope, worktree: "other" }, "Deliver objective", criteria)).not.toBe(id)
    expect(() => peer.create(scope, "Changed objective", criteria)).toThrow()
    const items = Array.from({ length: 2000 }, (_, i) => ({ key: String(i), source: "inventory" }))
    expect(ledger.inventory(id, items)).toBe(2000)
    expect(ledger.inventory(id, items)).toBe(0)
    expect(() => ledger.inventory(id, [{ key: "extra", source: "inventory" }, { key: "0", source: "other" }])).toThrow()
    expect(ledger.summary(id).counts.pending).toBe(2000)
    expect(ledger.complete(id)).toBe(false)
    ledger.seal(id)
    const first = ledger.claim(id, "one", 500, 60_000)
    const second = peer.claim(id, "two", 500, 60_000)
    const third = ledger.claim(id, "one", 500, 60_000)
    const fourth = peer.claim(id, "two", 500, 60_000)
    const claims = [...first, ...second, ...third, ...fourth]
    expect(new Set(claims.map((claim) => claim.key)).size).toBe(2000)
    expect(ledger.settle(id, first.map((claim) => ({ ...claim, worker: "wrong", state: "done" })))).toEqual(Array(500).fill(false))
    expect(peer.settle(id, claims.map((claim) => ({ ...claim, state: "done" })))).toEqual(Array(2000).fill(true))
    expect(ledger.evidence(id, "behavior", 1, "assertion", "assertion-ref")).toBe(true)
    expect(ledger.complete(id)).toBe(false)
    expect(ledger.evidence(id, "behavior", 1, "runtime", "check-ref")).toBe(true)
    expect(ledger.verify(id, "behavior", 1, "changed")).toBe(2)
    expect(peer.verify(id, "behavior", 1, "first")).toBeUndefined()
    expect(peer.summary(id).missing).toEqual([{ ...criteria[0], fingerprint: "changed", revision: 2 }])
    expect(ledger.evidence(id, "behavior", 1, "runtime", "stale-ref")).toBe(false)
    expect(ledger.complete(id)).toBe(false)
    expect(ledger.evidence(id, "behavior", 2, "runtime", "current-ref")).toBe(true)
    for (const item of items.slice(0, 20)) ledger.note(id, "checkpoint", item.key)
    const reopened = new MissionLedger(path)
    try {
      expect(reopened.summary(id)).toMatchObject({ objective: "Deliver objective", counts: { done: 2000 }, missing: [] })
      expect(reopened.summary(id).notes.length).toBe(10)
      expect(reopened.complete(id)).toBe(true)
      expect(peer.summary(id).complete).toBe(true)
    } finally {
      reopened.close()
    }
  } finally {
    peer.close()
    ledger.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a claim cannot settle an identical assignment in another mission", () => {
  const ledger = new MissionLedger(":memory:")
  try {
    const first = ledger.create(scope, "First objective", [])
    const second = ledger.create({ ...scope, session: "other" }, "Second objective", [])
    for (const id of [first, second]) ledger.inventory(id, [{ key: "item", source: "inventory" }])
    const [foreign] = ledger.claim(first, "worker", 1, 60_000)
    const [local] = ledger.claim(second, "worker", 1, 60_000)
    if (!foreign || !local) throw new Error("Expected both claims")
    expect({ ...foreign, mission: second }).toEqual(local)
    expect(ledger.settle(second, [{ ...foreign, state: "done" }])).toEqual([false])
    expect(ledger.summary(second).counts.running).toBe(1)
    expect(ledger.settle(second, [{ ...local, state: "done" }])).toEqual([true])
    expect(ledger.summary(first).counts.running).toBe(1)
  } finally {
    ledger.close()
  }
})

test("expired claims require reconciliation and cannot settle a new generation", async () => {
  const ledger = new MissionLedger(":memory:")
  try {
    const id = ledger.create(scope, "Deliver objective", [{ key: "behavior", kind: "runtime", fingerprint: "first" }])
    ledger.inventory(id, [{ key: "item", source: "inventory" }])
    ledger.seal(id)
    const [old] = ledger.claim(id, "worker", 1, 1)
    if (!old) throw new Error("Expected initial claim")
    await Bun.sleep(10)
    expect(ledger.claim(id, "worker", 1, 1000)).toEqual([])
    expect(ledger.summary(id).counts.reconcile).toBe(1)
    expect(ledger.complete(id)).toBe(false)
    expect(ledger.reconcile(id, old.key, old.generation, "pending", "checked-ref")).toBe(true)
    const [current] = ledger.claim(id, "worker", 1, 1000)
    if (!current) throw new Error("Expected reconciled claim")
    expect(current.generation).toBe(old.generation + 1)
    expect(ledger.settle(id, [{ ...old, state: "done" }, { ...current, state: "done" }])).toEqual([false, true])
    expect(ledger.complete(id)).toBe(false)
    expect(ledger.evidence(id, "behavior", 1, "runtime", "check-ref")).toBe(true)
    expect(ledger.complete(id)).toBe(true)
  } finally {
    ledger.close()
  }
})
