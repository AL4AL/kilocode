import type { ProviderFailure } from "@kilocode/sdk/v2/client"

export const KILO_PROVIDER_ID = "kilo"
export const LLAMA_CPP_PROVIDER_ID = "llama-cpp"

/** Whether an id belongs to a llama.cpp instance: the canonical first instance or a repeatable `llama-cpp-<name>` one. */
export function isLlama(id: unknown): boolean {
  if (typeof id !== "string") return false
  const value = id.toLowerCase()
  return value === LLAMA_CPP_PROVIDER_ID || value.startsWith(`${LLAMA_CPP_PROVIDER_ID}-`)
}
export const KILO_AUTO = { providerID: KILO_PROVIDER_ID, modelID: "kilo-auto/free" } as const
export const CUSTOM_PROVIDER_PACKAGES = ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@ai-sdk/anthropic"] as const
export type CustomProviderPackage = (typeof CUSTOM_PROVIDER_PACKAGES)[number]
export const CUSTOM_PROVIDER_PACKAGE: CustomProviderPackage = "@ai-sdk/openai-compatible"
export const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-_]*$/

// Legacy/static fallback for provider objects created before backend metadata is available.
export const PROVIDER_PRIORITY = [
  KILO_PROVIDER_ID,
  "anthropic",
  "deepseek",
  "openai",
  "google",
  "openrouter",
  "vercel",
  LLAMA_CPP_PROVIDER_ID,
] as const

export function isCustomProviderPackage(value: unknown): value is CustomProviderPackage {
  return CUSTOM_PROVIDER_PACKAGES.includes(value as CustomProviderPackage)
}

/** Whether a llama.cpp instance routes to the llama.cpp dialog (vs. the generic custom-provider dialog): the id must be a llama instance and its package the OpenAI-compatible one, so hand-made `llama-cpp-*` providers on other packages are not hijacked. */
export function isLlamaProvider(id: unknown, npm: unknown): boolean {
  return isLlama(id) && npm === CUSTOM_PROVIDER_PACKAGE
}

export function parseModelString(raw: string | undefined | null) {
  if (!raw) return null
  const slash = raw.indexOf("/")
  if (slash <= 0 || slash >= raw.length - 1) return null
  return { providerID: raw.slice(0, slash), modelID: raw.slice(slash + 1) }
}

export function providerOrderIndex(providerID: string, order = PROVIDER_PRIORITY) {
  const id = providerID.toLowerCase()
  if (isLlama(id)) {
    const found = order.indexOf(LLAMA_CPP_PROVIDER_ID as (typeof PROVIDER_PRIORITY)[number])
    return found >= 0 ? found : order.length
  }
  const index = order.indexOf(id as (typeof PROVIDER_PRIORITY)[number])
  return index >= 0 ? index : order.length
}

export function createKiloFallbackProvider() {
  return {
    id: KILO_PROVIDER_ID,
    name: "Kilo Gateway",
    source: "custom" as const,
    env: ["KILO_API_KEY"],
    metadata: {
      noteKey: "settings.providers.note.kilo",
      icon: KILO_PROVIDER_ID,
      priority: 0,
    },
    models: {},
  }
}

/** Look up the typed failure reported for a provider, if any. */
export function providerFailure(providerID: string, failures: ProviderFailure[]): ProviderFailure | undefined {
  return failures.find((item) => item.providerID === providerID)
}

/** Localization key (and interpolation vars) for a provider failure reason. Mirrors the CLI/TUI copy. */
export function providerFailureMessageKey(failure: ProviderFailure): { key: string; vars?: { status: number } } {
  switch (failure.kind) {
    case "unauthorized":
      return failure.status
        ? { key: "provider.failure.unauthorized", vars: { status: failure.status } }
        : { key: "provider.failure.unauthorizedNoStatus" }
    case "unauthenticated":
      return { key: "provider.failure.unauthenticated" }
    case "network":
      return { key: "provider.failure.network" }
    case "http":
      return failure.status
        ? { key: "provider.failure.http", vars: { status: failure.status } }
        : { key: "provider.failure.httpNoStatus" }
    case "schema":
      return { key: "provider.failure.schema" }
  }
}

/** Whether a failure reason should offer a sign-in action, per the canonical copy table. */
export function providerFailureNeedsSignIn(failure: ProviderFailure): boolean {
  return failure.kind === "unauthorized" || failure.kind === "unauthenticated"
}
