import type { SearxngConfig } from "../../types/messages/config"
import type { SearxngFailureLayer, SearxngProbeResult } from "../../types/messages/searxng"

/** Copy key for a probe failure layer; unknown layers fall back to the generic message. */
const FAILURE_KEYS: Record<SearxngFailureLayer, string> = {
  url: "error.url",
  network: "error.network",
  tls: "error.tls",
  auth: "error.auth",
  http: "error.http",
  "non-json": "error.nonJson",
  shape: "error.shape",
  timeout: "error.timeout",
  internal: "error.internal",
}

export function failureKey(layer: SearxngFailureLayer | undefined): string {
  return layer ? FAILURE_KEYS[layer] : FAILURE_KEYS.internal
}

/** Copy key for the project-override hint, or undefined when neither field is overridden. */
export function overrideKey(url: boolean, apiKey: boolean): string | undefined {
  if (url && apiKey) return "override.both"
  if (url) return "override.url"
  if (apiKey) return "override.apiKey"
  return undefined
}

export type SearxngTestState =
  | { status: "idle" }
  | { status: "testing"; requestId: string }
  | { status: "success"; result: SearxngProbeResult }
  | { status: "error"; result: SearxngProbeResult }

export function idleSearxngTest(): SearxngTestState {
  return { status: "idle" }
}

export function startSearxngTest(requestId: string): SearxngTestState {
  return { status: "testing", requestId }
}

/** Accept only the response for the request currently in flight. */
export function finishSearxngTest(
  state: SearxngTestState,
  requestId: string,
  result: SearxngProbeResult,
): SearxngTestState {
  if (state.status !== "testing" || state.requestId !== requestId) return state
  return result.ok ? { status: "success", result } : { status: "error", result }
}

export function resetSearxngTest(): SearxngTestState {
  return idleSearxngTest()
}

/** Editing either draft field clears the previous result and invalidates a waiting response. */
export function shouldResetSearxngTest(patch: { url?: string; api_key?: string }): boolean {
  return patch.url !== undefined || patch.api_key !== undefined
}

export type SearxngTestInput = {
  url?: string
  api_key?: string
  workspace: string
}

/** Ignore the first observed value; reset only after an effective input or workspace change. */
export function shouldResetSearxngInput(previous: SearxngTestInput | undefined, next: SearxngTestInput): boolean {
  if (previous === undefined) return false
  return previous.url !== next.url || previous.api_key !== next.api_key || previous.workspace !== next.workspace
}

// Module-level so switching settings tabs and remounting BrowserTab cannot reuse an id.
let requestCount = 0

export function nextSearxngRequestId(): string {
  requestCount += 1
  return `searxng-${requestCount}`
}

export function isValidSearxngUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

/** An empty URL disables the button; a non-empty invalid URL is still sent for backend guidance. */
export function canTestSearxng(config: SearxngConfig | undefined): boolean {
  return Boolean(config?.url?.trim())
}

export function shouldShowEnableHint(config: SearxngConfig | undefined): boolean {
  return config?.enabled !== true
}

/**
 * The server config is the fully merged view. A global draft still wins for fields the
 * workspace does not override, which matches what the tool will use after saving.
 */
export function effectiveSearxng(
  base: SearxngConfig | undefined,
  draft: SearxngConfig | undefined,
  workspace: SearxngConfig | undefined,
): SearxngConfig {
  const result: SearxngConfig = { ...(base ?? {}) }
  if (!draft) return result
  if (workspace?.enabled === undefined && draft.enabled !== undefined) result.enabled = draft.enabled
  if (workspace?.url === undefined && draft.url !== undefined) result.url = draft.url
  if (workspace?.api_key === undefined && draft.api_key !== undefined) result.api_key = draft.api_key
  return result
}
