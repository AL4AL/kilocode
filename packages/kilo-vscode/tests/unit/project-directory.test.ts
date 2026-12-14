import { describe, expect, it } from "bun:test"
import {
  canon,
  dirsOf,
  label,
  resolvePanelProjectDirectory,
  resolvePrimary,
  resolveProjectDirectory,
} from "../../src/project-directory"

describe("project directory resolution", () => {
  const folders = [{ uri: { fsPath: "/repo-a" } }, { uri: { fsPath: "/repo-b" } }]

  it("prefers the active editor project", () => {
    expect(resolvePanelProjectDirectory("/repo-b", folders)).toBe("/repo-b")
  })

  it("uses the only open workspace", () => {
    expect(resolvePanelProjectDirectory(undefined, [folders[0]])).toBe("/repo-a")
  })

  it("disables project scope when a multi-root workspace is ambiguous", () => {
    expect(resolvePanelProjectDirectory(undefined, folders)).toBeNull()
  })

  it("preserves an explicit null project override", () => {
    expect(resolveProjectDirectory(null, () => "/repo-a")).toBeUndefined()
  })
})

describe("multi-root primary resolution", () => {
  const dirs = ["/repo-a", "/repo-b"]

  it("canon folds separators and dot segments", () => {
    expect(canon("/repo-a/")).toBe("/repo-a")
    expect(canon("/repo-a//sub/../")).toBe("/repo-a")
    expect(canon("/")).toBe("/")
    expect(canon("C:\\repo\\")).toBe("C:/repo")
  })

  it("dirsOf keeps local file folders only, de-duplicated", () => {
    expect(
      dirsOf([
        { uri: { fsPath: "/a/", scheme: "file" } },
        { uri: { fsPath: "/a", scheme: "file" } },
        { uri: { fsPath: "", scheme: "file" } },
        { uri: { fsPath: "/remote", scheme: "vscode-remote" } },
        { uri: { fsPath: "/b" } },
      ]),
    ).toEqual(["/a", "/b"])
  })

  it("explicit pick beats active editor and saved", () => {
    expect(resolvePrimary({ pick: "/repo-b/", active: "/repo-a", saved: "/repo-a", dirs })).toBe("/repo-b")
  })

  it("active editor beats saved", () => {
    expect(resolvePrimary({ active: "/repo-b", saved: "/repo-a", dirs })).toBe("/repo-b")
  })

  it("saved is used when nothing is picked or active", () => {
    expect(resolvePrimary({ saved: "/repo-a", dirs })).toBe("/repo-a")
  })

  it("stale signals (removed folders) are skipped, never retargeted", () => {
    expect(resolvePrimary({ pick: "/gone", active: "/repo-b", dirs })).toBe("/repo-b")
    expect(resolvePrimary({ saved: "/gone", dirs })).toBeUndefined()
  })

  it("a single folder needs no signal", () => {
    expect(resolvePrimary({ dirs: ["/only"] })).toBe("/only")
  })

  it("several folders with no signal stay unresolved instead of taking the first", () => {
    expect(resolvePrimary({ dirs })).toBeUndefined()
    expect(resolvePrimary({ dirs: [] })).toBeUndefined()
  })

  it("labels disambiguate same-name roots with parent segments", () => {
    const roots = ["/work/api", "/playground/api", "/work/web"]
    expect(label("/work/web", roots)).toBe("web")
    expect(label("/work/api", roots)).toBe("work/api")
    expect(label("/playground/api", roots)).toBe("playground/api")
    expect(label("/", ["/"])).toBe("/")
  })
})
