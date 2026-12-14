import { describe, expect, test } from "bun:test"
import path from "path"
import { containsPath, spanRoots, type InstanceContext } from "../../src/project/instance-context"

// Restores the boundary coverage lost with test/file/path-traversal.test.ts. The
// "inside directory OR worktree, except worktree === '/'" policy is Kilo-facing: it
// gates plan files, background processes, shell permissions, config classification,
// and LSP filtering, where a worktree path outside the working directory must not
// trigger the external_directory permission.

const root = path.resolve("/repo")

// containsPath only reads directory and worktree. Span roots, when present, are additional boundaries.
type Ctx = { directory: string; worktree: string; roots?: string[] }
const ctx = (input: Ctx) => input as unknown as InstanceContext

describe("containsPath", () => {
  test("allows paths inside the working directory", () => {
    const c = ctx({ directory: root, worktree: root })
    expect(containsPath(path.join(root, "foo.txt"), c)).toBe(true)
    expect(containsPath(path.join(root, "src", "file.ts"), c)).toBe(true)
    expect(containsPath(root, c)).toBe(true)
  })

  test("allows worktree paths outside a nested working directory (monorepo subdirectory)", () => {
    const c = ctx({ directory: path.join(root, "packages", "lib"), worktree: root })
    expect(containsPath(path.join(root, ".opencode", "state"), c)).toBe(true)
    expect(containsPath(path.join(root, "packages", "other", "file.ts"), c)).toBe(true)
    expect(containsPath(root, c)).toBe(true)
  })

  test("rejects paths outside both directory and worktree", () => {
    const c = ctx({ directory: path.join(root, "packages", "lib"), worktree: root })
    expect(containsPath(path.resolve("/etc/passwd"), c)).toBe(false)
    expect(containsPath(path.resolve("/tmp/other-project"), c)).toBe(false)
  })

  test("rejects .. escapes and prefix collisions", () => {
    const c = ctx({ directory: root, worktree: root })
    expect(containsPath(path.join(root, "..", "escape.txt"), c)).toBe(false)
    expect(containsPath(path.join(root, "src", "..", "..", "etc"), c)).toBe(false)
    expect(containsPath(`${root}-other${path.sep}file`, c)).toBe(false)
  })

  test("worktree '/' (non-git project) does not allow arbitrary paths", () => {
    const c = ctx({ directory: path.join(root, "project"), worktree: "/" })
    expect(containsPath(path.join(root, "project", "file.txt"), c)).toBe(true)
    expect(containsPath(path.resolve("/etc/passwd"), c)).toBe(false)
    expect(containsPath(path.resolve("/tmp/other"), c)).toBe(false)
  })

  test("allows paths inside a span root outside directory and worktree", () => {
    const peer = path.resolve("/repo-b")
    const c = ctx({ directory: root, worktree: root, roots: [peer] })
    expect(containsPath(path.join(peer, "src", "file.ts"), c)).toBe(true)
    expect(containsPath(peer, c)).toBe(true)
    expect(containsPath(`${peer}-other${path.sep}file`, c)).toBe(false)
    expect(containsPath(path.resolve("/etc/passwd"), c)).toBe(false)
  })

  test("span root '/' grants nothing", () => {
    const c = ctx({ directory: path.join(root, "project"), worktree: "/", roots: ["/"] })
    expect(containsPath(path.resolve("/etc/passwd"), c)).toBe(false)
    expect(containsPath(path.join(root, "project", "file.txt"), c)).toBe(true)
  })
})

describe("spanRoots", () => {
  const peer = path.resolve("/repo-b")

  test("returns the window folders when the primary is one of them", () => {
    const c = ctx({ directory: root, worktree: root, roots: [root, peer] })
    expect(spanRoots(c)).toEqual([root, peer])
  })

  test("de-duplicates and drops the filesystem root", () => {
    const c = ctx({ directory: root, worktree: root, roots: [root, "/", `${root}/`, peer, peer] })
    expect(spanRoots(c)).toEqual([root, peer])
  })

  test("a folder nested inside another open folder is covered by the outer root once", () => {
    const inner = path.join(root, "inner")
    const c = ctx({ directory: root, worktree: root, roots: [root, inner, peer] })
    expect(spanRoots(c)).toEqual([root, peer])
  })

  test("a primary outside the window folders sees no span", () => {
    const c = ctx({ directory: path.resolve("/elsewhere"), worktree: root, roots: [root, peer] })
    expect(spanRoots(c)).toEqual([])
  })

  test("no roots means no span, and a single folder is its own span", () => {
    expect(spanRoots(ctx({ directory: root, worktree: root }))).toEqual([])
    expect(spanRoots(ctx({ directory: root, worktree: root, roots: [root] }))).toEqual([root])
  })
})
