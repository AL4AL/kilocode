import { describe, expect, it } from "bun:test"
import {
  canon,
  dirsOf,
  label,
  resolvePanelProjectDirectory,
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

describe("multi-root folders", () => {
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

  it("keeps workspace order, so the first folder is the silent draft anchor", () => {
    // There is no choose-one resolution any more: every open folder is in scope, and the
    // first folder only anchors backend config/project for a new task.
    expect(dirsOf([{ uri: { fsPath: "/repo-b" } }, { uri: { fsPath: "/repo-a" } }])).toEqual(["/repo-b", "/repo-a"])
    expect(dirsOf([{ uri: { fsPath: "/repo-b" } }, { uri: { fsPath: "/repo-a" } }]).at(0)).toBe("/repo-b")
    expect(dirs).toEqual(["/repo-a", "/repo-b"])
  })

  it("labels disambiguate same-name roots with parent segments", () => {
    const roots = ["/work/api", "/playground/api", "/work/web"]
    expect(label("/work/web", roots)).toBe("web")
    expect(label("/work/api", roots)).toBe("work/api")
    expect(label("/playground/api", roots)).toBe("playground/api")
    expect(label("/", ["/"])).toBe("/")
  })
})
