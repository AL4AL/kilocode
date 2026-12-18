import { copyFile, lstat, mkdir, readdir, rm, stat } from "node:fs/promises"
import { join, relative } from "node:path"

/**
 * One-time first-run migration from the legacy Kilo Code Surge extension
 * (`al4al.kilo-code-surge`) to Monster Coding Agent (`al4al.monster-coding-agent`):
 * VS Code keys global storage by extension id, so the new id starts with an
 * empty directory while sessions/auth live in the legacy one under `kilo-cli/`.
 *
 * Copies `src` into `dest` only when `dest` is missing or empty; a non-empty
 * `dest` is never overwritten, and a missing `src` is a no-op. Safe to run on
 * every activation (idempotent once `dest` has content).
 *
 * Symlinks are followed: a symlink to a directory is recursed, a symlink to a
 * file copies the target's contents, and a broken symlink is skipped (it
 * holds no data to migrate). On any copy error, everything created in `dest`
 * is rolled back to missing/empty so the next activation retries cleanly
 * instead of treating a partial copy as migrated. `src` is never modified.
 *
 * Workspace storage is intentionally not migrated: VS Code regenerates it,
 * and sessions/auth are global. The legacy CLI cache (`kilo-cli/cache`) is also
 * skipped: it is disposable, can be many gigabytes, and the CLI cache now lives
 * in the user's XDG cache directory instead of globalStorage.
 */
const legacyCache = join("kilo-cli", "cache")

async function entries(path: string) {
  return readdir(path, { withFileTypes: true }).catch(() => undefined)
}

async function walk(src: string, dest: string, base = src) {
  await mkdir(dest, { recursive: true })
  for (const entry of await readdir(src, { withFileTypes: true })) {
    const from = join(src, entry.name)
    if (relative(base, from) === legacyCache) continue
    const to = join(dest, entry.name)
    if (entry.isSymbolicLink()) {
      const info = await stat(from).catch((err) => {
        if (err instanceof Error && "code" in err && err.code === "ENOENT") return undefined
        throw err
      })
      if (!info) continue
      if (info.isDirectory()) await walk(from, to, base)
      if (info.isFile()) await copyFile(from, to)
      continue
    }
    if (entry.isDirectory()) await walk(from, to, base)
    if (entry.isFile()) await copyFile(from, to)
  }
}

async function clean(dest: string, fresh: boolean) {
  if (!fresh) {
    for (const name of await readdir(dest)) await rm(join(dest, name), { recursive: true, force: true })
    return
  }
  const info = await lstat(dest).catch(() => undefined)
  if (!info?.isDirectory()) return
  await rm(dest, { recursive: true, force: true })
}

export async function copy(src: string, dest: string) {
  const top = await entries(src)
  if (!top) return
  const existing = await entries(dest)
  if (existing?.length) return
  const fresh = !(await lstat(dest).catch(() => undefined))
  try {
    await walk(src, dest)
  } catch (err) {
    // Best-effort rollback: its failure must not mask the copy error, which
    // the caller logs. Swallowing it here is deliberate — see clean().
    await clean(dest, fresh).catch(() => undefined)
    throw err
  }
}
