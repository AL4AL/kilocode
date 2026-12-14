import type { Hints } from "../../../../src/shared/fetch-models"
import { isLlama, LLAMA_CPP_PROVIDER_ID, PROVIDER_ID_PATTERN } from "../../../../src/shared/provider-model"

export const LLAMA_CPP_DEFAULTS = {
  name: "llama.cpp",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "sk-local",
  modelID: "qwen36-local",
  modelName: "Qwen3.6-35B local",
  context: "131072",
  output: "32768",
  timeout: "600000",
  temperature: "0.6",
  topP: "0.95",
  topK: "20",
  reasoning: true,
  toolCall: true,
  thinking: true,
}

/**
 * One editable model row. Generation/limit fields are optional strings so a
 * hand-written config that omits them round-trips unchanged: `undefined`
 * means "absent in the saved config", while a present-but-empty string is a
 * validation error. Newly fetched/manual models are stamped with the
 * instance defaults, so they are always present there.
 */
export type LlamaModel = {
  id: string
  name: string
  context?: string
  output?: string
  input?: string
  /** Model-level `temperature` flag, preserved exactly as saved. */
  temp?: boolean
  temperature?: string
  topP?: string
  topK?: string
  reasoning?: boolean
  toolCall?: boolean
  thinking?: boolean
  /** Model keys the form does not edit (modalities, variants, …), preserved verbatim. */
  extra?: Record<string, unknown>
  /** Model option keys the form does not edit, preserved verbatim. */
  opts?: Record<string, unknown>
}

/**
 * Instance fields plus the defaults stamped onto newly fetched/manual
 * models. Per-model fields are the source of truth once a model exists.
 */
export type LlamaForm = {
  name: string
  providerID: string
  baseURL: string
  apiKey: string
  timeout: string
  context: string
  output: string
  temperature: string
  topP: string
  topK: string
  reasoning: boolean
  toolCall: boolean
  thinking: boolean
  models: LlamaModel[]
}

export type LlamaConfig = {
  npm: "@ai-sdk/openai-compatible"
  name: string
  options: { baseURL: string; timeout: number }
  models: Record<
    string,
    {
      name: string
      reasoning?: boolean
      tool_call?: boolean
      temperature?: boolean
      limit?: { context: number; input?: number; output: number }
      options?: {
        temperature?: number
        topP?: number
        topK?: number
        enable_thinking?: boolean
        [key: string]: unknown
      }
      [key: string]: unknown
    }
  >
}

export type LlamaErrors = {
  name?: string
  providerID?: string
  baseURL?: string
  timeout?: string
  context?: string
  output?: string
  temperature?: string
  topP?: string
  topK?: string
  model?: string
  models?: Array<{
    id?: string
    name?: string
    context?: string
    output?: string
    input?: string
    temperature?: string
    topP?: string
    topK?: string
  }>
}

export type LlamaResult = { config?: LlamaConfig; providerID?: string; errors: LlamaErrors }

function numeric(value: string, min: number, max: number, integer = false) {
  const number = value.trim() ? Number(value) : Number.NaN
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) return
  return number
}

function check(value: string | undefined, min: number, max: number, integer = false) {
  if (value === undefined) return
  return numeric(value, min, max, integer)
}

function parseURL(value: string) {
  if (!URL.canParse(value)) return
  const url = new URL(value)
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return
  }
  return url
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (typeof value === "number") return String(value)
  return
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function count(value: unknown): string | undefined {
  const found = text(value)
  if (found === undefined) return
  return check(found, 1, 2_147_483_647, true) === undefined ? undefined : found.trim()
}

/**
 * Normalize a llama.cpp base URL: strip trailing slashes and append `/v1`
 * when the path does not already end with it (the OpenAI-compatible API of
 * `llama-server` lives under `/v1`). Unparseable input is returned trimmed
 * and slash-stripped so validation can report it. Query strings and fragments
 * are preserved verbatim — never silently dropped: validation rejects them
 * before anything is saved, and the host rejects them before fetching.
 */
export function normalizeBaseURL(value: string) {
  const trimmed = value.trim().replace(/\/+$/, "")
  if (!URL.canParse(trimmed)) return trimmed
  const parsed = new URL(trimmed)
  const path = parsed.pathname.replace(/\/+$/, "")
  parsed.pathname = path.endsWith("/v1") ? path : `${path}/v1`
  return parsed.toString().replace(/\/+$/, "")
}

function slug(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "")
}

/** Suggest a free provider id for a new instance from its display name. */
export function suggestID(name: string, taken: Iterable<string>) {
  const used = new Set(taken)
  const found = slug(name)
  const base =
    !found || found === "llama-cpp"
      ? LLAMA_CPP_PROVIDER_ID
      : found.startsWith("llama-cpp-")
        ? found
        : `llama-cpp-${found}`
  if (!used.has(base)) return base
  let n = 2
  while (used.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

/** Stamp a newly fetched/manual model from the instance defaults, applying any `/props` hints. */
export function toModel(fetched: { id: string; name: string }, form: LlamaForm, hints?: Hints): LlamaModel {
  const out = Number(form.output)
  const output =
    hints?.context !== undefined && Number.isFinite(out) && out > hints.context ? String(hints.context) : form.output
  return {
    id: fetched.id,
    name: fetched.name.trim() || fetched.id,
    context: hints?.context !== undefined ? String(hints.context) : form.context,
    output,
    temp: true,
    temperature: form.temperature,
    topP: form.topP,
    topK: form.topK,
    reasoning: form.reasoning,
    toolCall: hints?.tools ?? form.toolCall,
    thinking: form.thinking,
  }
}

/** A fresh create-mode form: defaults, the first-instance id unless taken, and one default model. */
export function defaultForm(taken: Iterable<string> = [], providerID?: string): LlamaForm {
  const form: LlamaForm = {
    name: LLAMA_CPP_DEFAULTS.name,
    providerID: providerID ?? suggestID(LLAMA_CPP_DEFAULTS.name, taken),
    baseURL: LLAMA_CPP_DEFAULTS.baseURL,
    apiKey: LLAMA_CPP_DEFAULTS.apiKey,
    timeout: LLAMA_CPP_DEFAULTS.timeout,
    context: LLAMA_CPP_DEFAULTS.context,
    output: LLAMA_CPP_DEFAULTS.output,
    temperature: LLAMA_CPP_DEFAULTS.temperature,
    topP: LLAMA_CPP_DEFAULTS.topP,
    topK: LLAMA_CPP_DEFAULTS.topK,
    reasoning: LLAMA_CPP_DEFAULTS.reasoning,
    toolCall: LLAMA_CPP_DEFAULTS.toolCall,
    thinking: LLAMA_CPP_DEFAULTS.thinking,
    models: [],
  }
  form.models = [toModel({ id: LLAMA_CPP_DEFAULTS.modelID, name: LLAMA_CPP_DEFAULTS.modelName }, form)]
  return form
}

const MODEL_KEYS = new Set(["name", "reasoning", "tool_call", "temperature", "limit", "options"])
const OPTION_KEYS = new Set(["temperature", "topP", "topK", "enable_thinking"])

function read(entry: [string, unknown]): LlamaModel {
  const model = record(entry[1])
  const limit = record(model.limit)
  const options = record(model.options)
  const extra = Object.fromEntries(Object.entries(model).filter(([key]) => !MODEL_KEYS.has(key)))
  const opts = Object.fromEntries(Object.entries(options).filter(([key]) => !OPTION_KEYS.has(key)))
  return {
    id: entry[0],
    name: text(model.name) || entry[0],
    context: text(limit.context),
    output: text(limit.output),
    input: count(limit.input),
    temp: bool(model.temperature),
    temperature: text(options.temperature),
    topP: text(options.topP),
    topK: text(options.topK),
    reasoning: bool(model.reasoning),
    toolCall: bool(model.tool_call),
    thinking: bool(options.enable_thinking),
    ...(Object.keys(extra).length > 0 ? { extra } : {}),
    ...(Object.keys(opts).length > 0 ? { opts } : {}),
  }
}

function pick(value: string | undefined, fallback: string) {
  return value ?? fallback
}

function flag(value: boolean | undefined, fallback: boolean) {
  return value ?? fallback
}

const STAMP: LlamaModel = {
  id: "",
  name: "",
  context: LLAMA_CPP_DEFAULTS.context,
  output: LLAMA_CPP_DEFAULTS.output,
  temp: true,
  temperature: LLAMA_CPP_DEFAULTS.temperature,
  topP: LLAMA_CPP_DEFAULTS.topP,
  topK: LLAMA_CPP_DEFAULTS.topK,
  reasoning: LLAMA_CPP_DEFAULTS.reasoning,
  toolCall: LLAMA_CPP_DEFAULTS.toolCall,
  thinking: LLAMA_CPP_DEFAULTS.thinking,
}

/**
 * Parse a saved provider config into the edit form, keeping every model (in
 * config order) and every field exactly as saved. `apiKey` is the masked /
 * caller-resolved key, since secrets never reach the webview.
 */
export function parseConfig(providerID: string, cfg: unknown, apiKey: string): LlamaForm {
  const root = record(cfg)
  const opts = record(root.options)
  const models = Object.entries(record(root.models)).map(read)
  const stamp = models.at(0) ?? STAMP
  const url = text(opts.baseURL)
  const form: LlamaForm = {
    name: text(root.name) || LLAMA_CPP_DEFAULTS.name,
    providerID,
    baseURL: url ? normalizeBaseURL(url) : LLAMA_CPP_DEFAULTS.baseURL,
    apiKey,
    timeout: pick(text(opts.timeout), LLAMA_CPP_DEFAULTS.timeout),
    context: pick(stamp.context, LLAMA_CPP_DEFAULTS.context),
    output: pick(stamp.output, LLAMA_CPP_DEFAULTS.output),
    temperature: pick(stamp.temperature, LLAMA_CPP_DEFAULTS.temperature),
    topP: pick(stamp.topP, LLAMA_CPP_DEFAULTS.topP),
    topK: pick(stamp.topK, LLAMA_CPP_DEFAULTS.topK),
    reasoning: flag(stamp.reasoning, LLAMA_CPP_DEFAULTS.reasoning),
    toolCall: flag(stamp.toolCall, LLAMA_CPP_DEFAULTS.toolCall),
    thinking: flag(stamp.thinking, LLAMA_CPP_DEFAULTS.thinking),
    models,
  }
  if (form.models.length === 0) {
    form.models = [toModel({ id: LLAMA_CPP_DEFAULTS.modelID, name: LLAMA_CPP_DEFAULTS.modelName }, form)]
  }
  return form
}

type Numbers = {
  context?: number
  output?: number
  input?: number
  temperature?: number
  topP?: number
  topK?: number
}

function build(model: LlamaModel, value: Numbers): LlamaConfig["models"][string] {
  const options: NonNullable<LlamaConfig["models"][string]["options"]> = {
    ...(value.temperature !== undefined ? { temperature: value.temperature } : {}),
    ...(value.topP !== undefined ? { topP: value.topP } : {}),
    ...(value.topK !== undefined ? { topK: value.topK } : {}),
    ...(model.thinking !== undefined ? { enable_thinking: model.thinking } : {}),
    ...model.opts,
  }
  return {
    name: model.name.trim(),
    ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
    ...(model.toolCall !== undefined ? { tool_call: model.toolCall } : {}),
    ...(model.temp !== undefined ? { temperature: model.temp } : {}),
    ...(value.context !== undefined && value.output !== undefined
      ? {
          limit: {
            context: value.context,
            ...(value.input !== undefined ? { input: value.input } : {}),
            output: value.output,
          },
        }
      : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...model.extra,
  }
}

type Row = NonNullable<LlamaErrors["models"]>[number]
type Opts = { existing?: Iterable<string>; disabled?: Iterable<string>; editing?: boolean }

function num(value: string | undefined, min: number, max: number, integer = false) {
  const found = check(value, min, max, integer)
  return { found, bad: value !== undefined && found === undefined }
}

function pair(err: Row, model: LlamaModel) {
  if (model.context !== undefined && model.output === undefined) err.output = "settings.providers.llamaCpp.error.output"
  if (model.output !== undefined && model.context === undefined)
    err.context = "settings.providers.llamaCpp.error.context"
}

function need(err: Row) {
  err.context ??= "settings.providers.llamaCpp.error.context"
  err.output ??= "settings.providers.llamaCpp.error.output"
}

function checkID(form: LlamaForm, opts: Opts, errors: LlamaErrors) {
  const providerID = form.providerID.trim()
  if (!providerID) errors.providerID = "provider.custom.error.providerID.required"
  else if (!PROVIDER_ID_PATTERN.test(providerID)) errors.providerID = "provider.custom.error.providerID.format"
  else if (!isLlama(providerID)) errors.providerID = "settings.providers.llamaCpp.error.providerID.prefix"
  else if (
    !opts.editing &&
    new Set(opts.existing ?? []).has(providerID) &&
    !new Set(opts.disabled ?? []).has(providerID)
  ) {
    errors.providerID = "provider.custom.error.providerID.exists"
  }
  if (!form.name.trim()) errors.name = "provider.custom.error.name.required"
  return providerID
}

function checkDefaults(form: LlamaForm, errors: LlamaErrors) {
  const context = numeric(form.context, 1, 2_097_152, true)
  const output = numeric(form.output, 1, 1_048_576, true)
  const timeout = numeric(form.timeout, 1_000, 3_600_000, true)
  const temperature = numeric(form.temperature, 0, 2)
  const topP = numeric(form.topP, 0, 1)
  const topK = numeric(form.topK, 1, 1_000, true)
  if (context === undefined) errors.context = "settings.providers.llamaCpp.error.context"
  if (output === undefined || (context !== undefined && output > context)) {
    errors.output = "settings.providers.llamaCpp.error.output"
  }
  if (timeout === undefined) errors.timeout = "settings.providers.llamaCpp.error.timeout"
  if (temperature === undefined) errors.temperature = "settings.providers.llamaCpp.error.temperature"
  if (topP === undefined) errors.topP = "settings.providers.llamaCpp.error.topP"
  if (topK === undefined) errors.topK = "settings.providers.llamaCpp.error.topK"
  return { context, output, timeout, temperature, topP, topK }
}

function checkModel(model: LlamaModel, seen: Set<string>, models: LlamaConfig["models"]): Row {
  const err: Row = {}
  const id = model.id.trim()
  if (!id || /\s/.test(id)) err.id = "settings.providers.llamaCpp.error.modelID"
  else if (seen.has(id.toLowerCase())) err.id = "provider.custom.error.duplicate"
  else seen.add(id.toLowerCase())
  if (!model.name.trim()) err.name = "settings.providers.llamaCpp.error.modelName"

  const ctx = num(model.context, 1, 2_097_152, true)
  if (ctx.bad) err.context = "settings.providers.llamaCpp.error.context"
  const out = num(model.output, 1, 1_048_576, true)
  if (out.bad) err.output = "settings.providers.llamaCpp.error.output"
  pair(err, model)
  if (ctx.found !== undefined && out.found !== undefined && out.found > ctx.found) {
    err.output = "settings.providers.llamaCpp.error.output"
  }

  const input = num(model.input, 1, 2_147_483_647, true)
  if (input.bad) err.input = "settings.providers.llamaCpp.error.context"
  if (model.input !== undefined && (model.context === undefined || model.output === undefined)) need(err)

  const temp = num(model.temperature, 0, 2)
  if (temp.bad) err.temperature = "settings.providers.llamaCpp.error.temperature"
  const tp = num(model.topP, 0, 1)
  if (tp.bad) err.topP = "settings.providers.llamaCpp.error.topP"
  const tk = num(model.topK, 1, 1_000, true)
  if (tk.bad) err.topK = "settings.providers.llamaCpp.error.topK"

  if (Object.keys(err).length === 0) {
    models[id] = build(model, {
      context: ctx.found,
      output: out.found,
      input: input.found,
      temperature: temp.found,
      topP: tp.found,
      topK: tk.found,
    })
  }
  return err
}

export function validateLlamaCppForm(form: LlamaForm, opts: Opts = {}): LlamaResult {
  const errors: LlamaErrors = {}
  const providerID = checkID(form, opts, errors)

  const parsed = parseURL(form.baseURL.trim())
  if (!parsed) errors.baseURL = "settings.providers.llamaCpp.error.baseURL"

  const { context, output, timeout, temperature, topP, topK } = checkDefaults(form, errors)

  if (form.models.length === 0) errors.model = "settings.providers.llamaCpp.error.models"

  const seen = new Set<string>()
  const models: LlamaConfig["models"] = {}
  const rows = form.models.map((model) => checkModel(model, seen, models))
  if (rows.some((row) => Object.keys(row).length > 0)) errors.models = rows

  if (
    Object.keys(errors).length > 0 ||
    !parsed ||
    context === undefined ||
    output === undefined ||
    timeout === undefined ||
    temperature === undefined ||
    topP === undefined ||
    topK === undefined
  ) {
    return { errors }
  }

  return {
    errors,
    providerID,
    config: {
      npm: "@ai-sdk/openai-compatible",
      name: form.name.trim(),
      options: { baseURL: normalizeBaseURL(parsed.toString()), timeout },
      models,
    },
  }
}

export { LLAMA_CPP_PROVIDER_ID }
