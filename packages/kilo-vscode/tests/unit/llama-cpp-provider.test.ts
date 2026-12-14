import { describe, expect, it } from "bun:test"
import {
  LLAMA_CPP_PROVIDER_ID,
  defaultForm,
  normalizeBaseURL,
  parseConfig,
  suggestID,
  toModel,
  validateLlamaCppForm,
} from "../../webview-ui/src/components/settings/llama-cpp-provider"
import { isLlama, isLlamaProvider } from "../../src/shared/provider-model"
import { sanitizeCustomProviderConfig } from "../../src/shared/custom-provider"

describe("llama.cpp provider id constants", () => {
  it("keeps the canonical first-instance id", () => {
    expect(LLAMA_CPP_PROVIDER_ID).toBe("llama-cpp")
  })
})

describe("isLlama / isLlamaProvider routing guard", () => {
  it("matches the canonical id and llama-cpp- prefixed instances only", () => {
    expect(isLlama("llama-cpp")).toBe(true)
    expect(isLlama("llama-cpp-2")).toBe(true)
    expect(isLlama("llama-cpp-gpu-box")).toBe(true)
    expect(isLlama("llama-cpv")).toBe(false)
    expect(isLlama("xllama-cpp")).toBe(false)
    expect(isLlama("my-provider")).toBe(false)
    expect(isLlama(undefined)).toBe(false)
    expect(isLlama(42)).toBe(false)
  })

  it("routes to the llama dialog only for the openai-compatible package", () => {
    expect(isLlamaProvider("llama-cpp", "@ai-sdk/openai-compatible")).toBe(true)
    expect(isLlamaProvider("llama-cpp-2", "@ai-sdk/openai-compatible")).toBe(true)
    expect(isLlamaProvider("llama-cpp-x", "@ai-sdk/openai")).toBe(false)
    expect(isLlamaProvider("llama-cpp-x", "@ai-sdk/anthropic")).toBe(false)
    expect(isLlamaProvider("llama-cpp-x", undefined)).toBe(false)
    expect(isLlamaProvider("my-provider", "@ai-sdk/openai-compatible")).toBe(false)
  })
})

describe("normalizeBaseURL", () => {
  it("appends /v1 to a bare host", () => {
    expect(normalizeBaseURL("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080/v1")
  })

  it("keeps an existing /v1 suffix", () => {
    expect(normalizeBaseURL("http://127.0.0.1:8080/v1")).toBe("http://127.0.0.1:8080/v1")
  })

  it("strips trailing slashes", () => {
    expect(normalizeBaseURL("http://127.0.0.1:8080/v1/")).toBe("http://127.0.0.1:8080/v1")
    expect(normalizeBaseURL("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080/v1")
  })

  it("appends /v1 after a path prefix", () => {
    expect(normalizeBaseURL("http://host:8080/prefix")).toBe("http://host:8080/prefix/v1")
    expect(normalizeBaseURL("http://host:8080/prefix/v1")).toBe("http://host:8080/prefix/v1")
    expect(normalizeBaseURL("http://host:8080/prefix/v1/")).toBe("http://host:8080/prefix/v1")
  })

  it("trims whitespace", () => {
    expect(normalizeBaseURL("  http://host:8080  ")).toBe("http://host:8080/v1")
  })

  it("preserves query and fragment instead of silently dropping them", () => {
    expect(normalizeBaseURL("http://host:8080/v1?token=x")).toBe("http://host:8080/v1?token=x")
    expect(normalizeBaseURL("http://host:8080/v1#frag")).toBe("http://host:8080/v1#frag")
  })
})

describe("suggestID", () => {
  it("suggests the canonical id for the default name when free", () => {
    expect(suggestID("llama.cpp", [])).toBe("llama-cpp")
  })

  it("suggests llama-cpp-2 when the canonical id is taken", () => {
    expect(suggestID("llama.cpp", ["llama-cpp"])).toBe("llama-cpp-2")
    expect(suggestID("llama.cpp", ["llama-cpp", "llama-cpp-2"])).toBe("llama-cpp-3")
  })

  it("slugifies the instance name under the prefix", () => {
    expect(suggestID("GPU Box", [])).toBe("llama-cpp-gpu-box")
    expect(suggestID("  My Server!!  ", [])).toBe("llama-cpp-my-server")
  })

  it("suffixes a taken slug instead of colliding", () => {
    expect(suggestID("GPU Box", ["llama-cpp", "llama-cpp-gpu-box"])).toBe("llama-cpp-gpu-box-2")
  })

  it("keeps an already-prefixed slug and falls back for an empty name", () => {
    expect(suggestID("llama-cpp-fast", [])).toBe("llama-cpp-fast")
    expect(suggestID("", [])).toBe("llama-cpp")
    expect(suggestID("!!!", ["llama-cpp"])).toBe("llama-cpp-2")
  })
})

describe("default form validation", () => {
  it("accepts the defaults as the canonical llama-cpp instance", () => {
    const form = defaultForm([])
    expect(form.providerID).toBe("llama-cpp")
    const result = validateLlamaCppForm(form)
    expect(result.errors).toEqual({})
    expect(result.config).toBeDefined()
    const out = sanitizeCustomProviderConfig(result.config)
    expect(out).toEqual({
      value: {
        npm: "@ai-sdk/openai-compatible",
        name: "llama.cpp",
        options: { baseURL: "http://127.0.0.1:8080/v1", timeout: 600000 },
        models: {
          "qwen36-local": {
            name: "Qwen3.6-35B local",
            reasoning: true,
            tool_call: true,
            temperature: true,
            limit: { context: 131072, output: 32768 },
            options: { temperature: 0.6, topP: 0.95, topK: 20, enable_thinking: true },
          },
        },
      },
    })
  })

  it("normalizes a base URL without /v1 in the saved config", () => {
    const form = defaultForm([])
    form.baseURL = "http://127.0.0.1:8080/"
    const result = validateLlamaCppForm(form)
    expect(result.config?.options.baseURL).toBe("http://127.0.0.1:8080/v1")
  })

  it("reports the malformed fields", () => {
    const form = defaultForm([])
    form.baseURL = "file:///tmp/server"
    form.timeout = "5"
    form.temperature = "9"
    form.topP = "-1"
    form.topK = "0"
    form.models[0].id = "model id"
    form.models[0].name = ""
    form.models[0].context = "10"
    form.models[0].output = "11"
    const result = validateLlamaCppForm(form)
    expect(Object.keys(result.errors).sort()).toEqual(["baseURL", "models", "temperature", "timeout", "topK", "topP"])
    expect(result.errors.baseURL).toBe("settings.providers.llamaCpp.error.baseURL")
    expect(result.errors.timeout).toBe("settings.providers.llamaCpp.error.timeout")
    expect(result.errors.temperature).toBe("settings.providers.llamaCpp.error.temperature")
    expect(result.errors.topP).toBe("settings.providers.llamaCpp.error.topP")
    expect(result.errors.topK).toBe("settings.providers.llamaCpp.error.topK")
    expect(result.errors.models?.at(0)?.id).toBe("settings.providers.llamaCpp.error.modelID")
    expect(result.errors.models?.at(0)?.name).toBe("settings.providers.llamaCpp.error.modelName")
    expect(result.errors.models?.at(0)?.output).toBe("settings.providers.llamaCpp.error.output")
    expect(result.config).toBeUndefined()
  })

  it("rejects an embedded-credentials base URL", () => {
    const form = defaultForm([])
    form.baseURL = "http://user:pass@127.0.0.1:8080/v1"
    expect(validateLlamaCppForm(form).errors.baseURL).toBe("settings.providers.llamaCpp.error.baseURL")
  })

  it("rejects a base URL with a query string or fragment rather than dropping it", () => {
    for (const baseURL of [
      "http://127.0.0.1:8080/v1?token=x",
      "http://127.0.0.1:8080/v1#frag",
      "http://127.0.0.1:8080?token=x",
    ]) {
      const form = defaultForm([])
      form.baseURL = baseURL
      const result = validateLlamaCppForm(form)
      expect(result.errors.baseURL).toBe("settings.providers.llamaCpp.error.baseURL")
      expect(result.config).toBeUndefined()
    }
  })

  it("rejects a non-llama provider id", () => {
    const form = defaultForm([])
    form.providerID = "gpu-box"
    const result = validateLlamaCppForm(form)
    expect(result.errors.providerID).toBe("settings.providers.llamaCpp.error.providerID.prefix")
    expect(result.config).toBeUndefined()
  })

  it("rejects a colliding provider id but allows reusing a disabled one", () => {
    const form = defaultForm([])
    form.providerID = "llama-cpp-2"
    const clash = validateLlamaCppForm(form, { existing: ["llama-cpp-2"] })
    expect(clash.errors.providerID).toBe("provider.custom.error.providerID.exists")
    expect(clash.config).toBeUndefined()

    const reused = validateLlamaCppForm(form, { existing: ["llama-cpp-2"], disabled: ["llama-cpp-2"] })
    expect(reused.errors.providerID).toBeUndefined()
    expect(reused.config).toBeDefined()
  })

  it("rejects duplicate model ids and an empty model list", () => {
    const form = defaultForm([])
    form.models.push({ ...form.models[0] })
    expect(validateLlamaCppForm(form).errors.models?.at(1)?.id).toBe("provider.custom.error.duplicate")

    form.models = []
    expect(validateLlamaCppForm(form).errors.model).toBe("settings.providers.llamaCpp.error.models")
  })
})

describe("toModel /props hints", () => {
  it("stamps fetched models from the defaults without hints", () => {
    const form = defaultForm([])
    const model = toModel({ id: "m1", name: "M1" }, form)
    expect(model).toEqual({
      id: "m1",
      name: "M1",
      context: "131072",
      output: "32768",
      temp: true,
      temperature: "0.6",
      topP: "0.95",
      topK: "20",
      reasoning: true,
      toolCall: true,
      thinking: true,
    })
  })

  it("applies context and tool hints to newly fetched models only", () => {
    const form = defaultForm([])
    const model = toModel({ id: "m1", name: "M1" }, form, { context: 65536, tools: false })
    expect(model.context).toBe("65536")
    expect(model.toolCall).toBe(false)
    expect(model.output).toBe("32768")
  })

  it("clamps the stamped output to a small hinted context", () => {
    const form = defaultForm([])
    const model = toModel({ id: "m1", name: "M1" }, form, { context: 4096 })
    expect(model.context).toBe("4096")
    expect(model.output).toBe("4096")
    expect(model.toolCall).toBe(true)
  })
})

describe("legacy multi-model configs", () => {
  const cfg = {
    npm: "@ai-sdk/openai-compatible",
    name: "llama.cpp",
    options: { baseURL: "http://127.0.0.1:8080/v1", timeout: 600000 },
    models: {
      "model-a": {
        name: "Model A",
        reasoning: true,
        tool_call: true,
        temperature: true,
        limit: { context: 131072, output: 32768 },
        options: { temperature: 0.6, topP: 0.95, topK: 20, enable_thinking: true, seed: 7 },
      },
      "model-b": {
        name: "Model B",
        reasoning: false,
        tool_call: false,
        limit: { context: 32768, output: 8192 },
        options: { temperature: 0.2 },
      },
    },
  }

  it("preserves every model and per-model option through a save round-trip", () => {
    const form = parseConfig("llama-cpp", cfg, "********")
    expect(form.models.map((item) => item.id)).toEqual(["model-a", "model-b"])
    const result = validateLlamaCppForm(form, { editing: true, existing: ["llama-cpp"] })
    expect(result.errors).toEqual({})
    expect(sanitizeCustomProviderConfig(result.config)).toEqual(sanitizeCustomProviderConfig(cfg))
  })

  it("keeps a second instance independent of the first", () => {
    const form = defaultForm(["llama-cpp"])
    expect(form.providerID).toBe("llama-cpp-2")
    form.name = "GPU box"
    form.baseURL = "http://192.168.1.20:1234"
    form.models = [toModel({ id: "fast-model", name: "Fast" }, form), toModel({ id: "slow-model", name: "Slow" }, form)]
    const result = validateLlamaCppForm(form, { existing: ["llama-cpp"] })
    expect(result.providerID).toBe("llama-cpp-2")
    expect(result.config?.name).toBe("GPU box")
    expect(result.config?.options.baseURL).toBe("http://192.168.1.20:1234/v1")
    expect(Object.keys(result.config?.models ?? {})).toEqual(["fast-model", "slow-model"])
  })
})
