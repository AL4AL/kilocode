import { afterEach, describe, expect, it } from "bun:test"
import { fetchModels, fetchOpenAIModels, fetchProps, parseProps } from "../../src/shared/fetch-models"

let server: ReturnType<typeof Bun.serve> | undefined
let mode = "ok"

afterEach(() => {
  server?.stop(true)
  server = undefined
  mode = "ok"
})

function start() {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/props") {
        if (mode === "props500") return new Response("nope", { status: 500 })
        if (mode === "propsGarbage")
          return new Response("not json", { headers: { "content-type": "application/json" } })
        return Response.json({
          default_generation_settings: { n_ctx: 65536 },
          chat_template_caps: { supports_tools: false },
        })
      }
      if (url.pathname === "/v1/models" || url.pathname === "/models") {
        if (mode === "auth") return new Response("denied", { status: 401 })
        return Response.json({
          data: [
            { id: "b-model" },
            { id: "a-model", name: "A Model" },
            { id: "b-model" },
            { id: "  " },
            { name: "no-id" },
          ],
        })
      }
      return new Response("missing", { status: 404 })
    },
  })
  return server.url.origin
}

describe("parseProps", () => {
  it("parses a full llama.cpp props payload", () => {
    expect(
      parseProps({
        default_generation_settings: { n_ctx: 131072 },
        chat_template_caps: { supports_tools: true },
      }),
    ).toEqual({ context: 131072, tools: true })
  })

  it("falls back through n_ctx and context_size in order", () => {
    expect(parseProps({ n_ctx: 4096 }).context).toBe(4096)
    expect(parseProps({ context_size: 8192 }).context).toBe(8192)
    expect(parseProps({ default_generation_settings: { n_ctx: 2048 }, n_ctx: 4096 }).context).toBe(2048)
  })

  it("reads tool support variants and reports an explicit false", () => {
    expect(parseProps({ chat_template_caps: { supports_tool_calls: true } }).tools).toBe(true)
    expect(parseProps({ chat_template_caps: { supports_tools: false } }).tools).toBe(false)
  })

  it("returns undefined hints for garbage payloads", () => {
    expect(parseProps(null)).toBeUndefined()
    expect(parseProps("props")).toBeUndefined()
    expect(parseProps([])).toBeUndefined()
    expect(parseProps({ default_generation_settings: { n_ctx: "big" } })).toBeUndefined()
    expect(parseProps({})).toBeUndefined()
  })

  it("ignores out-of-range context values", () => {
    expect(parseProps({ n_ctx: 0 })).toBeUndefined()
    expect(parseProps({ n_ctx: -5 })).toBeUndefined()
    expect(parseProps({ n_ctx: 2_147_483_648 })).toBeUndefined()
  })
})

describe("fetchModels with /props hints", () => {
  it("fetches and sorts models and returns props hints", async () => {
    const origin = start()
    const out = await fetchModels({ baseURL: `${origin}/v1`, props: true })
    expect(out.models).toEqual([
      { id: "a-model", name: "A Model" },
      { id: "b-model", name: "b-model" },
    ])
    expect(out.props).toEqual({ context: 65536, tools: false })
  })

  it("derives the props URL when the base URL has no /v1 segment", async () => {
    const origin = start()
    expect(await fetchProps({ baseURL: origin })).toEqual({ context: 65536, tools: false })
  })

  it("still returns models when /props fails or returns garbage", async () => {
    const origin = start()
    mode = "props500"
    const failed = await fetchModels({ baseURL: `${origin}/v1`, props: true })
    expect(failed.models).toHaveLength(2)
    expect(failed.props).toBeUndefined()

    mode = "propsGarbage"
    const garbage = await fetchModels({ baseURL: `${origin}/v1`, props: true })
    expect(garbage.models).toHaveLength(2)
    expect(garbage.props).toBeUndefined()
  })

  it("surfaces an auth error from models even when props is requested", async () => {
    const origin = start()
    mode = "auth"
    const run = fetchModels({ baseURL: `${origin}/v1`, props: true })
    await expect(run).rejects.toMatchObject({ status: 401 })
  })
})

describe("host-side scheme guard", () => {
  it("rejects non-http base URLs", async () => {
    await expect(fetchOpenAIModels({ baseURL: "file:///tmp/server" })).rejects.toThrow("http:// or https://")
    await expect(fetchOpenAIModels({ baseURL: "ftp://example.com/v1" })).rejects.toThrow("http:// or https://")
    await expect(fetchOpenAIModels({ baseURL: "http://user:pass@example.com/v1" })).rejects.toThrow(
      "http:// or https://",
    )
  })

  it("rejects a base URL with a query string or fragment", async () => {
    const origin = start()
    await expect(fetchOpenAIModels({ baseURL: `${origin}/v1?token=x` })).rejects.toThrow("query")
    await expect(fetchOpenAIModels({ baseURL: `${origin}/v1#frag` })).rejects.toThrow("query")
    await expect(fetchModels({ baseURL: `${origin}/v1?token=x`, props: true })).rejects.toThrow("query")
    expect(await fetchProps({ baseURL: `${origin}/v1?token=x` })).toBeUndefined()
  })

  it("returns no hints for a non-http props probe", async () => {
    expect(await fetchProps({ baseURL: "file:///tmp/server" })).toBeUndefined()
  })
})
