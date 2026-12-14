import { describe, expect, it } from "bun:test"

import { clamp, clear, key, rows, set } from "../../webview-ui/src/components/settings/compaction-thresholds"
import { ConfigState, configUnsetPaths, pruneConfigSet } from "../../webview-ui/src/utils/config-utils"

describe("compaction-thresholds key", () => {
  it("joins provider and model id, keeping slashes inside model ids", () => {
    expect(key("anthropic", "claude-sonnet")).toBe("anthropic/claude-sonnet")
    expect(key("kilo", "kilo-auto/free")).toBe("kilo/kilo-auto/free")
  })
})

describe("compaction-thresholds clamp", () => {
  it("clamps to the schema range like the global limit field", () => {
    expect(clamp("0")).toBe(1)
    expect(clamp("-5")).toBe(1)
    expect(clamp("50")).toBe(50)
    expect(clamp("101")).toBe(100)
    expect(clamp(" 80 ")).toBe(80)
  })

  it("rejects empty and non-numeric text", () => {
    expect(clamp("")).toBeUndefined()
    expect(clamp("  ")).toBeUndefined()
    expect(clamp("abc")).toBeUndefined()
    expect(clamp("Infinity")).toBeUndefined()
  })
})

describe("compaction-thresholds rows", () => {
  it("lists numeric overrides sorted by key and skips null fallbacks", () => {
    expect(rows({ "b/two": null, "a/one": 50, "c/three": 80 })).toEqual([
      { name: "a/one", pct: 50 },
      { name: "c/three", pct: 80 },
    ])
    expect(rows(undefined)).toEqual([])
    expect(rows(null)).toEqual([])
  })
})

describe("compaction-thresholds set and clear", () => {
  it("adds and updates immutably", () => {
    const map = { "a/one": 50 }
    const added = set(map, "b/two", "75")
    expect(added).toEqual({ "a/one": 50, "b/two": 75 })
    expect(set(map, "a/one", "25")).toEqual({ "a/one": 25 })
    expect(map).toEqual({ "a/one": 50 })
    expect(set(undefined, "a/one", "50")).toEqual({ "a/one": 50 })
  })

  it("clamps added values and no-ops on empty or invalid text", () => {
    expect(set({}, "a/one", "0")).toEqual({ "a/one": 1 })
    expect(set({}, "a/one", "250")).toEqual({ "a/one": 100 })
    expect(set({ "a/one": 50 }, "a/one", "")).toBeUndefined()
    expect(set({ "a/one": 50 }, "a/one", "abc")).toBeUndefined()
    expect(set({}, "", "50")).toBeUndefined()
  })

  it("clears with an explicit null sentinel", () => {
    expect(clear({ "a/one": 50, "b/two": 80 }, "a/one")).toEqual({ "a/one": null, "b/two": 80 })
    expect(clear(undefined, "a/one")).toEqual({ "a/one": null })
  })

  it("removes through updateConfig because omitted keys survive deep merge", () => {
    const s = new ConfigState()
    const name = key("kilo", "kilo-auto/free")
    s.handleConfigLoaded({ compaction: { thresholds: { [name]: 50, "a/b": 80 } } })

    // A partial that omits the key leaves the saved override in place.
    s.updateConfig({ compaction: { thresholds: { "a/b": 81 } } })
    expect(s.config.compaction?.thresholds?.[name]).toBe(50)

    // Clearing writes null: gone from the optimistic view, kept in the draft,
    // and sent on save as an unset path that deletes the key from kilo.jsonc.
    s.updateConfig({ compaction: { thresholds: clear(s.config.compaction?.thresholds, name) } })
    expect(s.config.compaction?.thresholds?.[name]).toBeUndefined()
    expect(s.draft.compaction?.thresholds?.[name]).toBeNull()
    expect(configUnsetPaths(s.draft)).toContainEqual(["compaction", "thresholds", name])
    expect(pruneConfigSet(s.draft)).toEqual({ compaction: { thresholds: { "a/b": 81 } } })
  })
})
