import { afterEach, describe, expect, it } from "bun:test"
import { chmod, mkdtemp, readFile, readdir, rm, symlink, writeFile, mkdir } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { copy } from "../../src/services/cli-backend/legacy-storage"

const roots: string[] = []

async function root() {
  const dir = await mkdtemp(join(tmpdir(), "monster-legacy-"))
  roots.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function seed(src: string) {
  await mkdir(join(src, "kilo-cli"), { recursive: true })
  await writeFile(join(src, "kilo-cli", "auth.json"), '{"token":"legacy"}')
  await writeFile(join(src, "state.json"), '{"session":"ses_1"}')
}

describe("copy legacy global storage", () => {
  it("copies contents including nested kilo-cli/auth.json when dest is missing", async () => {
    const base = await root()
    const src = join(base, "al4al.kilo-code-surge")
    const dest = join(base, "al4al.monster-coding-agent")
    await seed(src)

    await copy(src, dest)

    expect(await readFile(join(dest, "kilo-cli", "auth.json"), "utf8")).toBe('{"token":"legacy"}')
    expect(await readFile(join(dest, "state.json"), "utf8")).toBe('{"session":"ses_1"}')
  })

  it("copies into an existing empty dest directory", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    await seed(src)
    await mkdir(dest, { recursive: true })

    await copy(src, dest)

    expect(existsSync(join(dest, "kilo-cli", "auth.json"))).toBe(true)
  })

  it("is a no-op when dest is non-empty and preserves the sentinel", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    await seed(src)
    await mkdir(dest, { recursive: true })
    await writeFile(join(dest, "sentinel.txt"), "keep-me")

    await copy(src, dest)

    expect(await readFile(join(dest, "sentinel.txt"), "utf8")).toBe("keep-me")
    expect(existsSync(join(dest, "kilo-cli", "auth.json"))).toBe(false)
  })

  it("is a no-op when src is missing", async () => {
    const base = await root()
    const dest = join(base, "dest")

    await copy(join(base, "missing"), dest)

    expect(existsSync(dest)).toBe(false)
  })

  it("is idempotent: a second run does not overwrite migrated data", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    await seed(src)

    await copy(src, dest)
    await writeFile(join(src, "kilo-cli", "auth.json"), '{"token":"rotated"}')
    await copy(src, dest)

    expect(await readFile(join(dest, "kilo-cli", "auth.json"), "utf8")).toBe('{"token":"legacy"}')
  })

  it("copies a symlink-to-directory by following it, plus symlink-to-file contents; broken symlink is skipped", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    const real = join(base, "real")
    await mkdir(join(real, "sub"), { recursive: true })
    await writeFile(join(real, "sub", "file.txt"), "via-link")
    await writeFile(join(base, "note.txt"), "via-file-link")
    await mkdir(src, { recursive: true })
    await symlink(real, join(src, "link"), "dir")
    await symlink(join(base, "note.txt"), join(src, "note-link"))
    await symlink(join(base, "missing-target"), join(src, "broken-link"))

    await copy(src, dest)

    expect(await readFile(join(dest, "link", "sub", "file.txt"), "utf8")).toBe("via-link")
    expect(await readFile(join(dest, "note-link"), "utf8")).toBe("via-file-link")
    expect(existsSync(join(dest, "broken-link"))).toBe(false)
  })

  it("skips the legacy CLI cache tree", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    await seed(src)
    await mkdir(join(src, "kilo-cli", "cache", ".bun", "install"), { recursive: true })
    await writeFile(join(src, "kilo-cli", "cache", ".bun", "install", "blob.npm"), "cached")
    await mkdir(join(src, "kilo-cli", "cache", "kilo"), { recursive: true })
    await writeFile(join(src, "kilo-cli", "cache", "kilo", "models.json"), "{}")

    await copy(src, dest)

    expect(existsSync(join(dest, "kilo-cli", "auth.json"))).toBe(true)
    expect(existsSync(join(dest, "kilo-cli", "cache"))).toBe(false)
  })

  it("rolls back a partial copy on error and retries cleanly once the source is readable", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    await seed(src)
    const secret = join(src, "kilo-cli", "secret.json")
    await writeFile(secret, '{"secret":"s3cr3t"}')
    await chmod(secret, 0o000)

    await expect(copy(src, dest)).rejects.toThrow()
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(secret)).toBe(true)

    await chmod(secret, 0o644)
    await copy(src, dest)

    expect(await readFile(join(dest, "kilo-cli", "auth.json"), "utf8")).toBe('{"token":"legacy"}')
    expect(await readFile(join(dest, "kilo-cli", "secret.json"), "utf8")).toBe('{"secret":"s3cr3t"}')
    expect(await readFile(join(dest, "state.json"), "utf8")).toBe('{"session":"ses_1"}')
  })

  it("rolls back to empty (keeping an existing empty dest) on error and retries cleanly", async () => {
    const base = await root()
    const src = join(base, "src")
    const dest = join(base, "dest")
    await seed(src)
    const secret = join(src, "kilo-cli", "secret.json")
    await writeFile(secret, '{"secret":"s3cr3t"}')
    await chmod(secret, 0o000)
    await mkdir(dest, { recursive: true })

    await expect(copy(src, dest)).rejects.toThrow()
    expect(await readdir(dest)).toEqual([])

    await chmod(secret, 0o644)
    await copy(src, dest)

    expect(await readFile(join(dest, "kilo-cli", "secret.json"), "utf8")).toBe('{"secret":"s3cr3t"}')
  })
})
