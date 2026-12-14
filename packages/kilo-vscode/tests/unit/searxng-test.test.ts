import { describe, expect, test } from "bun:test"
import {
  canTestSearxng,
  effectiveSearxng,
  failureKey,
  finishSearxngTest,
  idleSearxngTest,
  isValidSearxngUrl,
  nextSearxngRequestId,
  overrideKey,
  resetSearxngTest,
  shouldResetSearxngInput,
  shouldResetSearxngTest,
  shouldShowEnableHint,
  startSearxngTest,
} from "../../webview-ui/src/components/settings/searxng-test"

describe("SearXNG test copy", () => {
  test("maps every failure layer to a distinct message key", () => {
    const keys = [
      failureKey("url"),
      failureKey("network"),
      failureKey("tls"),
      failureKey("auth"),
      failureKey("http"),
      failureKey("non-json"),
      failureKey("shape"),
      failureKey("timeout"),
      failureKey("internal"),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(failureKey("url")).toBe("error.url")
    expect(failureKey("non-json")).toBe("error.nonJson")
  })

  test("falls back to the internal message for an unknown layer", () => {
    expect(failureKey(undefined)).toBe("error.internal")
  })

  test("names the overridden fields, including both", () => {
    expect(overrideKey(false, false)).toBeUndefined()
    expect(overrideKey(true, false)).toBe("override.url")
    expect(overrideKey(false, true)).toBe("override.apiKey")
    expect(overrideKey(true, true)).toBe("override.both")
  })
})

describe("SearXNG test state", () => {
  test("an empty URL disables Test while an invalid non-empty URL is still sent", () => {
    expect(canTestSearxng({ url: "" })).toBe(false)
    expect(canTestSearxng({ url: "   " })).toBe(false)
    expect(canTestSearxng({ url: "not a url" })).toBe(true)
    expect(isValidSearxngUrl("not a url")).toBe(false)
    expect(isValidSearxngUrl("https://example.com")).toBe(true)
  })

  test("editing URL or key resets the result and ignores the stale response", () => {
    expect(shouldResetSearxngTest({ url: "http://localhost:8080" })).toBe(true)
    expect(shouldResetSearxngTest({ api_key: "secret" })).toBe(true)
    expect(shouldResetSearxngTest({ enabled: true })).toBe(false)

    let state = startSearxngTest("searxng-1")
    state = resetSearxngTest()
    expect(finishSearxngTest(state, "searxng-1", { ok: true, results: 1 })).toEqual(idleSearxngTest())
  })

  test("accepts only the current request id", () => {
    const testing = startSearxngTest("searxng-2")
    expect(finishSearxngTest(testing, "searxng-1", { ok: true })).toBe(testing)
    expect(finishSearxngTest(testing, "searxng-2", { ok: true, results: 0 })).toEqual({
      status: "success",
      result: { ok: true, results: 0 },
    })
  })

  test("success with zero results keeps the disabled hint", () => {
    const state = finishSearxngTest(startSearxngTest("searxng-3"), "searxng-3", { ok: true, results: 0 })
    expect(state).toEqual({ status: "success", result: { ok: true, results: 0 } })
    expect(shouldShowEnableHint({ enabled: false })).toBe(true)
    expect(shouldShowEnableHint({ enabled: true })).toBe(false)
  })

  test("request ids stay unique across calls", () => {
    expect(nextSearxngRequestId()).not.toBe(nextSearxngRequestId())
  })

  test("resets on effective input or workspace changes but not on mount", () => {
    const first = { url: "http://one", api_key: "key", workspace: "/workspace-a" }
    expect(shouldResetSearxngInput(undefined, first)).toBe(false)
    expect(shouldResetSearxngInput(first, { ...first })).toBe(false)
    expect(shouldResetSearxngInput(first, { ...first, url: "http://two" })).toBe(true)
    expect(shouldResetSearxngInput(first, { ...first, api_key: "next-key" })).toBe(true)
    expect(shouldResetSearxngInput(first, { ...first, workspace: "/workspace-b" })).toBe(true)
  })
})

describe("SearXNG effective config", () => {
  test("uses the merged server config and overlays an unsaved global draft", () => {
    expect(effectiveSearxng({ enabled: true, url: "http://merged" }, { url: "http://draft" }, undefined)).toEqual({
      enabled: true,
      url: "http://draft",
    })
  })

  test("does not let a global draft override a workspace field", () => {
    expect(
      effectiveSearxng(
        { enabled: true, url: "http://workspace", api_key: "workspace-key" },
        { url: "http://draft", api_key: "draft-key" },
        { url: "http://workspace" },
      ),
    ).toEqual({
      enabled: true,
      url: "http://workspace",
      api_key: "draft-key",
    })
  })
})
