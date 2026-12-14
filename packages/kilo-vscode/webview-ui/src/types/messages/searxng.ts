/**
 * SearXNG connection test messages.
 *
 * The webview asks the extension host to probe a URL with the backend transport. Nothing is
 * saved and no session or model is created by this request.
 */

export interface TestSearxngRequest {
  type: "testSearxng"
  requestId: string
  url: string
  apiKey?: string
}

export type SearxngFailureLayer =
  | "url"
  | "network"
  | "tls"
  | "auth"
  | "http"
  | "non-json"
  | "shape"
  | "timeout"
  | "internal"

export interface SearxngProbeResult {
  ok: boolean
  layer?: SearxngFailureLayer
  status?: number
  results?: number
  durationMs?: number
  topTitle?: string
  detail?: string
}

export interface SearxngTestedMessage {
  type: "searxngTested"
  requestId: string
  result: SearxngProbeResult
}
