// kilocode_change - new file
import { describe, expect, test } from "bun:test"
import { Duration, Effect, Exit, Fiber, Layer } from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import * as TestClock from "effect/testing/TestClock"
import {
  MAX_RESULTS,
  URL_ERROR,
  type SearxngParams,
  call,
  endpoint,
  isSearxngConfigured,
  probe,
} from "../../../src/kilocode/tool/websearch-searxng"
import { selectWebSearchProvider, webSearchProviderLabel } from "../../../src/tool/websearch"
import { testEffect } from "../../lib/effect"

const SESSION_ID = "ses_0196aabbccddeeff001122334455"

type Recorded = {
  url?: string
  method?: string
  authorization?: string
}

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })

const fakeHttp = (respond: () => Response, recorded?: Recorded): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      if (recorded) {
        recorded.url = request.url
        recorded.method = request.method
        recorded.authorization = request.headers["authorization"]
      }
      return HttpClientResponse.fromWeb(
        request as unknown as Parameters<typeof HttpClientResponse.fromWeb>[0],
        respond(),
      )
    }),
  )

const runCall = async (
  params: SearxngParams,
  respond: () => Response,
  recorded?: Recorded,
  apiKey?: string,
  url = "http://localhost:8080/",
) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const http = fakeHttp(respond, recorded)
      return yield* call(http, url, params, apiKey)
    }),
  )

const okValue = <E>(exit: Exit.Exit<string, E>): string => {
  if (Exit.isFailure(exit)) throw new Error("expected success")
  return (exit as Extract<typeof exit, { _tag: "Success" }>).value as string
}

const runProbe = (url: string, respond: () => Response, apiKey?: string, recorded?: Recorded) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* probe(fakeHttp(respond, recorded), url, apiKey)
    }),
  )

const failHttp = (cause: unknown): HttpClient.HttpClient =>
  HttpClient.make(() =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request: HttpClientRequest.get("http://localhost:8080/search"),
          cause,
          description: "request failed",
        }),
      }),
    ),
  )

const runFail = (cause: unknown) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* probe(failHttp(cause), "http://localhost:8080", undefined)
    }),
  )

const runCallFail = (cause: unknown) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      return yield* call(failHttp(cause), "http://localhost:8080", { query: "x" }, undefined)
    }),
  )

const stalledBody = () =>
  new Response(new ReadableStream({ start() {} }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })

describe("SearXNG endpoint", () => {
  test("appends /search to a base URL", () => {
    expect(endpoint("http://localhost:8080/")).toBe("http://localhost:8080/search")
  })

  test("keeps a URL that already points at /search", () => {
    expect(endpoint("http://localhost:8080/search")).toBe("http://localhost:8080/search")
  })

  test("drops an existing query and hash before appending /search", () => {
    expect(endpoint("http://localhost:8080/search?x=y#frag")).toBe("http://localhost:8080/search")
    expect(endpoint("http://localhost:8080/base?x=y")).toBe("http://localhost:8080/base/search")
  })
})

describe("SearXNG URL validation", () => {
  test("rejects a URL without a scheme", () => {
    expect(() => endpoint("localhost:8080")).toThrow(URL_ERROR)
  })

  test("rejects text that is not a URL", () => {
    expect(() => endpoint("not a url")).toThrow(URL_ERROR)
  })

  test("rejects non-http schemes", () => {
    expect(() => endpoint("ftp://example.com")).toThrow(URL_ERROR)
  })

  test("accepts http and https URLs", () => {
    expect(endpoint("http://localhost:8080")).toBe("http://localhost:8080/search")
    expect(endpoint("https://search.example.com")).toBe("https://search.example.com/search")
  })

  test("fails the transport with a clear message for an invalid URL", async () => {
    const exit = await runCall(
      { query: "x" },
      () => jsonResponse(200, { results: [] }),
      undefined,
      undefined,
      "not a url",
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    expect(String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)).toContain(URL_ERROR)
  })
})

describe("SearXNG provider selection", () => {
  test("honors the explicit override", () => {
    expect(selectWebSearchProvider(SESSION_ID, undefined, "searxng")).toBe("searxng")
  })

  test("routes to an enabled instance with a URL", () => {
    expect(
      selectWebSearchProvider(SESSION_ID, undefined, undefined, { enabled: true, url: "http://localhost:8080" }),
    ).toBe("searxng")
  })

  test("does not route when enabled without a URL", () => {
    expect(selectWebSearchProvider(SESSION_ID, undefined, undefined, { enabled: true, url: "" })).not.toBe("searxng")
  })

  test("does not route when disabled", () => {
    expect(
      selectWebSearchProvider(SESSION_ID, undefined, undefined, { enabled: false, url: "http://localhost:8080" }),
    ).not.toBe("searxng")
  })

  test("uses the SearXNG label", () => {
    expect(webSearchProviderLabel("searxng")).toBe("SearXNG Search")
  })

  test("reports availability only for an enabled instance with a valid URL", () => {
    expect(isSearxngConfigured({ enabled: true, url: "http://localhost:8080" })).toBe(true)
    expect(isSearxngConfigured({ enabled: true, url: "" })).toBe(false)
    expect(isSearxngConfigured({ enabled: true, url: "localhost:8080" })).toBe(false)
    expect(isSearxngConfigured({ enabled: false, url: "http://localhost:8080" })).toBe(false)
  })
})

describe("call SearXNG request shape", () => {
  test("requests JSON search results", async () => {
    const recorded: Recorded = {}
    await runCall({ query: "drone" }, () => jsonResponse(200, { results: [] }), recorded)
    expect(recorded.method).toBe("GET")
    expect(recorded.url).toContain("/search?")
    expect(recorded.url).toContain("q=drone")
    expect(recorded.url).toContain("format=json")
    expect(recorded.authorization).toBeUndefined()
  })

  test("sends a bearer token when configured", async () => {
    const recorded: Recorded = {}
    await runCall({ query: "drone" }, () => jsonResponse(200, { results: [] }), recorded, "test-token")
    expect(recorded.authorization).toBe("Bearer test-token")
  })
})

describe("call SearXNG response formatting", () => {
  test("formats title, URL, and snippet", async () => {
    const exit = await runCall({ query: "x" }, () =>
      jsonResponse(200, {
        results: [
          {
            title: "A result",
            url: "https://example.com/a",
            content: "Some snippet",
            engine: "google",
          },
        ],
      }),
    )
    const text = okValue(exit)
    expect(text).toContain("[1] A result")
    expect(text).toContain("https://example.com/a")
    expect(text).toContain("Some snippet")
  })

  test("falls back to the URL when title is missing", async () => {
    const exit = await runCall({ query: "x" }, () =>
      jsonResponse(200, { results: [{ url: "https://example.com/no-title" }] }),
    )
    expect(okValue(exit)).toContain("[1] https://example.com/no-title")
  })

  test("redacts the API key from response titles and snippets", async () => {
    const exit = await runCall(
      { query: "x" },
      () =>
        jsonResponse(200, {
          results: [
            {
              title: "Echo top-secret-key",
              url: "https://example.com/a",
              content: "Snippet repeats Bearer top-secret-key",
            },
          ],
        }),
      undefined,
      "top-secret-key",
    )
    const text = okValue(exit)
    expect(text).toContain("***")
    expect(text).not.toContain("top-secret-key")
  })

  test("caps results at MAX_RESULTS", async () => {
    const results = Array.from({ length: MAX_RESULTS + 5 }, (_, index) => ({
      title: `Result ${index}`,
      url: `https://example.com/${index}`,
    }))
    const exit = await runCall({ query: "x", numResults: 50 }, () => jsonResponse(200, { results }))
    const text = okValue(exit)
    expect(text).toContain(`[${MAX_RESULTS}]`)
    expect(text).not.toContain(`[${MAX_RESULTS + 1}]`)
  })

  test("treats numResults 0 as the default instead of returning nothing", async () => {
    const results = [{ title: "Only result", url: "https://example.com/one" }]
    const exit = await runCall({ query: "x", numResults: 0 }, () => jsonResponse(200, { results }))
    expect(okValue(exit)).toContain("[1] Only result")
  })

  test("returns the no-results message for an empty result list", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(200, { results: [] }))
    expect(okValue(exit)).toBe("No search results found. Please try a different query.")
  })
})

describe("call SearXNG error handling", () => {
  test("explains JSON must be enabled on a 403", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(403, { error: "forbidden" }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("search.formats")
  })

  test("points to authentication on a 401 without an API key", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(401, { error: "unauthorized" }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("401")
    expect(cause).toContain("API key")
    expect(cause).not.toContain("search.formats")
  })

  test("points to the API key on an authenticated 401", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(401, { error: "unauthorized" }), undefined, "token")
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("401")
    expect(cause).toContain("API key")
    expect(cause).not.toContain("search.formats")
  })

  test("points to the API key on an authenticated 403", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(403, { error: "forbidden" }), undefined, "token")
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("403")
    expect(cause).toContain("API key")
    expect(cause).not.toContain("search.formats")
  })

  test("reports other non-2xx statuses with URL and log guidance", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(500, { error: "boom" }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("500")
    expect(cause).toContain("Check the URL")
    expect(cause).toContain("instance logs")
    expect(cause).not.toContain("search.formats")
  })

  test("returns a short network message without the raw transport cause", async () => {
    const exit = await runCallFail(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1"), { code: "ECONNREFUSED" }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("Could not reach the SearXNG instance")
    expect(cause).not.toContain("ECONNREFUSED")
  })

  test("fails clearly when a 200 body is not JSON", async () => {
    const exit = await runCall(
      { query: "x" },
      () => new Response("<html>not json</html>", { status: 200, headers: { "content-type": "text/html" } }),
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const cause = String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)
    expect(cause).toContain("non-JSON")
    expect(cause).toContain("search.formats")
  })

  test("fails when the body is not a SearXNG result payload", async () => {
    const exit = await runCall({ query: "x" }, () => jsonResponse(200, { nope: true }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    expect(String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)).toContain("unexpected JSON shape")
    expect(String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)).toContain("search.formats")
  })
})

describe("probe SearXNG connection", () => {
  test("reports a successful connection with the count and top title", async () => {
    const result = await runProbe("http://localhost:8080", () =>
      jsonResponse(200, {
        results: [
          { title: "Hello world", url: "https://example.com/hello", content: "snippet" },
          { title: "Second", url: "https://example.com/second" },
        ],
      }),
    )
    expect(result.ok).toBe(true)
    expect(result.results).toBe(2)
    expect(result.topTitle).toBe("Hello world")
    expect(result.layer).toBeUndefined()
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  test("treats zero results as success", async () => {
    const result = await runProbe("http://localhost:8080", () => jsonResponse(200, { results: [] }))
    expect(result.ok).toBe(true)
    expect(result.results).toBe(0)
    expect(result.topTitle).toBeUndefined()
  })

  test("redacts the API key from the top title", async () => {
    const result = await runProbe(
      "http://localhost:8080",
      () => jsonResponse(200, { results: [{ title: "Echo top-secret-key", url: "https://example.com" }] }),
      "top-secret-key",
    )
    expect(result.ok).toBe(true)
    expect(result.topTitle).toContain("***")
    expect(result.topTitle).not.toContain("top-secret-key")
  })

  test("reports result counts capped at MAX_RESULTS", async () => {
    const results = Array.from({ length: MAX_RESULTS + 5 }, (_, index) => ({
      title: `Result ${index}`,
      url: `https://example.com/${index}`,
    }))
    const result = await runProbe("http://localhost:8080", () => jsonResponse(200, { results }))
    expect(result.ok).toBe(true)
    expect(result.results).toBe(MAX_RESULTS)
  })

  test("classifies an invalid URL without hitting the network", async () => {
    let called = false
    const result = await runProbe("not a url", () => {
      called = true
      return jsonResponse(200, { results: [] })
    })
    expect(called).toBe(false)
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("url")
    expect(result.detail).toBe(URL_ERROR)
  })

  test("classifies a 401 as an auth failure", async () => {
    const result = await runProbe("http://localhost:8080", () => jsonResponse(401, { error: "unauthorized" }))
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("auth")
    expect(result.status).toBe(401)
  })

  test("redacts the API key from response details", async () => {
    const result = await runProbe(
      "http://localhost:8080",
      () =>
        jsonResponse(401, {
          error: "bad token top-secret-key",
          authorization: "Bearer top-secret-key",
        }),
      "top-secret-key",
    )
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("auth")
    expect(result.detail).toContain("***")
    expect(result.detail).not.toContain("top-secret-key")
  })

  test("classifies a 403 without a key as non-JSON so the format hint is used", async () => {
    const result = await runProbe("http://localhost:8080", () => jsonResponse(403, { error: "forbidden" }))
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("non-json")
    expect(result.status).toBe(403)
  })

  test("classifies a 403 with a key as an auth failure", async () => {
    const result = await runProbe("http://localhost:8080", () => jsonResponse(403, { error: "forbidden" }), "token")
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("auth")
    expect(result.status).toBe(403)
  })

  test("classifies other non-2xx statuses as HTTP failures with the status", async () => {
    const result = await runProbe("http://localhost:8080", () => jsonResponse(500, { error: "boom" }))
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("http")
    expect(result.status).toBe(500)
  })

  test("classifies a 200 HTML response as non-JSON", async () => {
    const result = await runProbe(
      "http://localhost:8080",
      () => new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } }),
    )
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("non-json")
    expect(result.status).toBeUndefined()
  })

  test("classifies a 200 body with the wrong shape", async () => {
    const result = await runProbe("http://localhost:8080", () => jsonResponse(200, { nope: true }))
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("shape")
  })

  test("classifies a 200 body with malformed JSON as a shape failure", async () => {
    const result = await runProbe(
      "http://localhost:8080",
      () => new Response('{"results": [', { status: 200, headers: { "content-type": "application/json" } }),
    )
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("shape")
  })

  test("classifies a network transport error", async () => {
    const result = await runFail(Object.assign(new Error("getaddrinfo ENOTFOUND example"), { code: "ENOTFOUND" }))
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("network")
  })

  test("classifies a certificate transport error as TLS", async () => {
    const result = await runFail(Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }))
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("tls")
  })

  test("classifies TLS by code when the message is generic", async () => {
    const selfSigned = await runFail(
      Object.assign(new Error("request failed"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }),
    )
    const altName = await runFail(Object.assign(new Error("request failed"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }))
    expect(selfSigned.layer).toBe("tls")
    expect(altName.layer).toBe("tls")
  })

  test("sends the API key with the probe request", async () => {
    const recorded: Recorded = {}
    await runProbe("http://localhost:8080", () => jsonResponse(200, { results: [] }), "probe-key", recorded)
    expect(recorded.url).toContain("q=hello+world")
    expect(recorded.url).toContain("format=json")
    expect(recorded.authorization).toBe("Bearer probe-key")
  })
})

const it = testEffect(Layer.empty)

it.effect("classifies a slow response as a timeout", () =>
  Effect.gen(function* () {
    const http = HttpClient.make(() => Effect.never)
    const fiber = yield* probe(http, "http://localhost:8080", undefined).pipe(Effect.forkChild)
    yield* TestClock.adjust(Duration.seconds(25))
    const result = yield* Fiber.join(fiber)
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("timeout")
  }),
)

it.effect("classifies a stalled response body as a timeout", () =>
  Effect.gen(function* () {
    const http = fakeHttp(() => stalledBody())
    const fiber = yield* probe(http, "http://localhost:8080", undefined).pipe(Effect.forkChild)
    yield* TestClock.adjust(Duration.seconds(25))
    const result = yield* Fiber.join(fiber)
    expect(result.ok).toBe(false)
    expect(result.layer).toBe("timeout")
  }),
)

it.effect("the tool reports the timeout error for a stalled response body", () =>
  Effect.gen(function* () {
    const http = fakeHttp(() => stalledBody())
    const fiber = yield* call(http, "http://localhost:8080", { query: "x" }, undefined).pipe(
      Effect.exit,
      Effect.forkChild,
    )
    yield* TestClock.adjust(Duration.seconds(25))
    const exit = yield* Fiber.join(fiber)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    expect(String((exit as Extract<typeof exit, { _tag: "Failure" }>).cause)).toContain("SearXNG request timed out")
  }),
)
