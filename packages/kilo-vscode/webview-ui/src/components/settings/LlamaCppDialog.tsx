import { Button } from "@kilocode/kilo-ui/button"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { IconButton } from "@kilocode/kilo-ui/icon-button"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { Switch } from "@kilocode/kilo-ui/switch"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { showToast } from "@kilocode/kilo-ui/toast"
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { useConfig } from "../../context/config"
import { useLanguage } from "../../context/language"
import { useProvider } from "../../context/provider"
import { useVSCode } from "../../context/vscode"
import type { ProviderConfig } from "../../types/messages"
import { createProviderAction } from "../../utils/provider-action"
import {
  defaultForm,
  normalizeBaseURL,
  parseConfig,
  suggestID,
  toModel,
  validateLlamaCppForm,
} from "./llama-cpp-provider"
import type { LlamaErrors } from "./llama-cpp-provider"
import type { Hints } from "../../../../src/shared/fetch-models"
import { MASKED_CUSTOM_PROVIDER_KEY, resolveCustomProviderKey } from "../../../../src/shared/custom-provider"

type Fetched = { id: string; name: string }

function fuzzy(query: string, target: string) {
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  let qi = 0
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) qi++
  }
  return qi === q.length
}

function initForm(cfg: ProviderConfig | undefined, id: string | undefined, key: string, taken: Set<string>) {
  if (!cfg) return defaultForm(taken, id)
  return parseConfig(id ?? "", cfg, key)
}

const LlamaCppDialog = (props: { providerID?: string }) => {
  const dialog = useDialog()
  const { config } = useConfig()
  const provider = useProvider()
  const language = useLanguage()
  const vscode = useVSCode()
  const action = createProviderAction(vscode)
  onCleanup(action.dispose)
  provider.trackDialog()

  const saved = props.providerID ? config().provider?.[props.providerID] : undefined
  const taken = () => new Set([...(config().disabled_providers ?? []), ...Object.keys(config().provider ?? {})])
  const [form, setForm] = createStore(
    initForm(saved, props.providerID, resolveCustomProviderKey(provider.authStates()[props.providerID ?? ""]), taken()),
  )
  const [errors, setErrors] = createStore<LlamaErrors>({})
  const [keyChanged, setKeyChanged] = createStore({ value: !saved })
  const [saving, setSaving] = createStore({ value: false })
  const [edited, setEdited] = createSignal(false)

  const [fetchURL, setFetchURL] = createSignal(form.baseURL)
  const [fetchKey, setFetchKey] = createSignal(form.apiKey === MASKED_CUSTOM_PROVIDER_KEY ? "" : form.apiKey)
  const [fetching, setFetching] = createSignal(false)
  const [fetchErr, setFetchErr] = createSignal<string>()
  const [fetchNote, setFetchNote] = createSignal<string>()
  const [fetched, setFetched] = createSignal<Fetched[]>([])
  const [picked, setPicked] = createSignal<string[]>([])
  const [hints, setHints] = createSignal<Hints>()
  const [search, setSearch] = createSignal("")
  const [query, setQuery] = createSignal("")
  let version = 0

  const shown = createMemo(() => {
    const q = query().trim()
    if (!q) return fetched()
    return fetched().filter((item) => fuzzy(q, item.id) || fuzzy(q, item.name))
  })

  createEffect(
    on(search, (value) => {
      const timer = setTimeout(() => setQuery(value), 150)
      onCleanup(() => clearTimeout(timer))
    }),
  )

  function canFetch(value: string) {
    return /^https?:\/\//i.test(value.trim())
  }

  function doFetch(url: string, raw: string) {
    const key = raw.trim() || undefined
    const fresh = normalizeBaseURL(url)
    version++
    const mine = version
    setFetching(true)
    setFetchErr(undefined)
    setFetchNote(undefined)
    const rid = crypto.randomUUID()
    const off = vscode.onMessage((msg) => {
      if (msg.type !== "customProviderModelsFetched" || msg.requestId !== rid) return
      off()
      if (mine !== version) return
      setFetching(false)
      if (msg.error) {
        setFetched([])
        setPicked([])
        setFetchErr(msg.auth ? language.t("provider.custom.models.fetch.authError") : msg.error)
        return
      }
      const list = msg.models ?? []
      setHints(msg.props)
      if (list.length === 0) {
        setFetched([])
        setPicked([])
        setFetchNote(language.t("provider.custom.models.fetch.empty"))
        return
      }
      const known = new Set(form.models.map((item) => item.id.trim().toLowerCase()).filter(Boolean))
      const next = list.filter((item) => !known.has(item.id.trim().toLowerCase()))
      setFetched(next)
      setPicked(next.map((item) => item.id))
      setFetchNote(next.length === 0 ? language.t("provider.custom.models.fetch.allExist") : undefined)
    })
    onCleanup(off)
    vscode.postMessage({
      type: "fetchCustomProviderModels",
      requestId: rid,
      baseURL: fresh,
      apiKey: key,
      providerID: key || !saved ? undefined : props.providerID,
      props: true,
    })
  }

  createEffect(
    on([fetchURL, fetchKey], ([url, key]) => {
      version++
      setFetched([])
      setPicked([])
      setFetchErr(undefined)
      setFetchNote(undefined)
      setSearch("")
      setQuery("")
      if (!canFetch(url)) return
      const timer = setTimeout(() => doFetch(url, key), 500)
      onCleanup(() => clearTimeout(timer))
    }),
  )

  function refresh() {
    doFetch(form.baseURL, form.apiKey === MASKED_CUSTOM_PROVIDER_KEY ? "" : form.apiKey)
  }

  function addPicked() {
    const known = new Set(form.models.map((item) => item.id.trim().toLowerCase()).filter(Boolean))
    const fresh = fetched().filter((item) => picked().includes(item.id) && !known.has(item.id.trim().toLowerCase()))
    if (fresh.length === 0) return
    setFetched(fetched().filter((item) => !picked().includes(item.id)))
    setPicked([])
    setForm(
      "models",
      produce((draft) => {
        for (const item of fresh) draft.push(toModel(item, form, hints()))
      }),
    )
    setFetchNote(language.t("provider.custom.models.fetch.added", { count: fresh.length }))
  }

  function update(
    key: "name" | "providerID" | "baseURL" | "timeout" | "context" | "output" | "temperature" | "topP" | "topK",
    value: string,
  ) {
    setForm(key, value)
    setErrors(key, undefined)
  }

  function toggle(key: "reasoning" | "toolCall" | "thinking", value: boolean) {
    setForm(key, value)
  }

  function updateModel(
    i: number,
    key: "id" | "name" | "context" | "output" | "temperature" | "topP" | "topK",
    value: string,
  ) {
    setForm("models", i, key, value)
    setErrors("models", i, key, undefined)
  }

  function toggleModel(i: number, key: "reasoning" | "toolCall" | "thinking", value: boolean) {
    setForm("models", i, key, value)
  }

  function save(e: SubmitEvent) {
    e.preventDefault()
    if (saving.value) return
    const result = validateLlamaCppForm(form, {
      editing: !!saved,
      existing: taken(),
      disabled: config().disabled_providers ?? [],
    })
    setErrors(reconcile(result.errors))
    if (!result.config || !result.providerID) return

    setSaving("value", true)
    action.send(
      {
        type: "saveCustomProvider",
        providerID: result.providerID,
        config: result.config,
        apiKey: keyChanged.value ? form.apiKey.trim() || undefined : undefined,
        apiKeyChanged: keyChanged.value,
      },
      {
        onConnected: () => {
          setSaving("value", false)
          dialog.close()
          showToast({
            variant: "success",
            icon: "circle-check",
            title: language.t("provider.connect.toast.connected.title", {
              provider: result.config?.name ?? "llama.cpp",
            }),
            description: language.t("provider.connect.toast.connected.description", {
              provider: result.config?.name ?? "llama.cpp",
            }),
          })
        },
        onError: (message) => {
          setSaving("value", false)
          showToast({ title: language.t("common.requestFailed"), description: message.message })
        },
      },
    )
  }

  const fieldError = (
    key:
      | "name"
      | "providerID"
      | "baseURL"
      | "timeout"
      | "context"
      | "output"
      | "temperature"
      | "topP"
      | "topK"
      | "model",
  ) => {
    const err = errors[key]
    return err ? language.t(err) : undefined
  }

  const modelError = (i: number, key: "id" | "name" | "context" | "output" | "temperature" | "topP" | "topK") => {
    const err = errors.models?.at(i)?.[key]
    return err ? language.t(err) : undefined
  }

  return (
    <Dialog
      title={language.t(saved ? "settings.providers.llamaCpp.edit" : "settings.providers.llamaCpp.title")}
      size="large"
      transition
    >
      <form
        onSubmit={save}
        style={{
          display: "flex",
          "flex-direction": "column",
          gap: "16px",
          padding: "0 16px 16px",
          "overflow-y": "auto",
          flex: 1,
        }}
      >
        <p style={{ margin: 0, color: "var(--text-weak-base)" }}>
          {language.t("settings.providers.llamaCpp.description")}
        </p>

        <TextField
          autofocus
          label={language.t("settings.providers.llamaCpp.instanceName")}
          value={form.name}
          onChange={(value) => {
            update("name", value)
            if (!saved && !edited()) setForm("providerID", suggestID(value, taken()))
          }}
          validationState={errors.name ? "invalid" : undefined}
          error={fieldError("name")}
        />
        <TextField
          label={language.t("provider.custom.field.providerID.label")}
          description={language.t("provider.custom.field.providerID.description")}
          placeholder={language.t("provider.custom.field.providerID.placeholder")}
          value={form.providerID}
          disabled={!!saved}
          onChange={(value) => {
            setEdited(true)
            update("providerID", value)
          }}
          validationState={errors.providerID ? "invalid" : undefined}
          error={fieldError("providerID")}
        />
        <TextField
          label={language.t("settings.providers.llamaCpp.baseURL")}
          description={language.t("settings.providers.llamaCpp.baseURLHint")}
          value={form.baseURL}
          onChange={(value) => {
            update("baseURL", value)
            setFetchURL(value)
          }}
          validationState={errors.baseURL ? "invalid" : undefined}
          error={fieldError("baseURL")}
        />
        <TextField
          type="password"
          label={language.t("settings.providers.llamaCpp.apiKey")}
          description={language.t("settings.providers.llamaCpp.apiKeyHint")}
          value={form.apiKey}
          onChange={(value) => {
            const key =
              !keyChanged.value && form.apiKey === MASKED_CUSTOM_PROVIDER_KEY ? value.replace(/^\*+/, "") : value
            setForm("apiKey", key)
            setKeyChanged("value", true)
            setFetchKey(key)
          }}
        />
        <TextField
          type="number"
          min="1000"
          max="3600000"
          step="1000"
          label={language.t("settings.providers.llamaCpp.timeout")}
          description={language.t("settings.providers.llamaCpp.timeoutHint")}
          value={form.timeout}
          onChange={(value) => update("timeout", value)}
          validationState={errors.timeout ? "invalid" : undefined}
          error={fieldError("timeout")}
        />

        <h4 style={{ margin: 0 }}>{language.t("settings.providers.llamaCpp.defaults")}</h4>
        <div style={{ display: "grid", "grid-template-columns": "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px" }}>
          <TextField
            type="number"
            min="1"
            max="2097152"
            step="1"
            label={language.t("settings.providers.llamaCpp.context")}
            description={language.t("settings.providers.llamaCpp.tokenHint")}
            value={form.context}
            onChange={(value) => update("context", value)}
            validationState={errors.context ? "invalid" : undefined}
            error={fieldError("context")}
          />
          <TextField
            type="number"
            min="1"
            max="1048576"
            step="1"
            label={language.t("settings.providers.llamaCpp.output")}
            description={language.t("settings.providers.llamaCpp.tokenHint")}
            value={form.output}
            onChange={(value) => update("output", value)}
            validationState={errors.output ? "invalid" : undefined}
            error={fieldError("output")}
          />
        </div>
        <h4 style={{ margin: 0 }}>{language.t("settings.providers.llamaCpp.generation")}</h4>
        <div style={{ display: "grid", "grid-template-columns": "repeat(auto-fit, minmax(140px, 1fr))", gap: "12px" }}>
          <TextField
            type="number"
            min="0"
            max="2"
            step="0.1"
            label={language.t("settings.providers.llamaCpp.temperature")}
            value={form.temperature}
            onChange={(value) => update("temperature", value)}
            validationState={errors.temperature ? "invalid" : undefined}
            error={fieldError("temperature")}
          />
          <TextField
            type="number"
            min="0"
            max="1"
            step="0.01"
            label={language.t("settings.providers.llamaCpp.topP")}
            value={form.topP}
            onChange={(value) => update("topP", value)}
            validationState={errors.topP ? "invalid" : undefined}
            error={fieldError("topP")}
          />
          <TextField
            type="number"
            min="1"
            max="1000"
            step="1"
            label={language.t("settings.providers.llamaCpp.topK")}
            value={form.topK}
            onChange={(value) => update("topK", value)}
            validationState={errors.topK ? "invalid" : undefined}
            error={fieldError("topK")}
          />
        </div>
        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <Switch checked={form.toolCall} onChange={(value) => toggle("toolCall", value)} hideLabel>
            {language.t("settings.providers.llamaCpp.toolCall")}
          </Switch>
          <Switch checked={form.reasoning} onChange={(value) => toggle("reasoning", value)} hideLabel>
            {language.t("settings.providers.llamaCpp.reasoning")}
          </Switch>
          <Switch checked={form.thinking} onChange={(value) => toggle("thinking", value)} hideLabel>
            {language.t("settings.providers.llamaCpp.thinking")}
          </Switch>
        </div>

        <h4 style={{ margin: 0 }}>{language.t("provider.custom.models.label")}</h4>
        <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
          <Button type="button" variant="secondary" onClick={refresh} disabled={fetching() || !canFetch(form.baseURL)}>
            {language.t("provider.custom.models.fetch.button")}
          </Button>
          <Show when={fetching()}>
            <Spinner />
          </Show>
        </div>
        <Show when={fetchErr()}>
          {(err) => (
            <span
              role="alert"
              style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-errorForeground)" }}
            >
              {err()}
            </span>
          )}
        </Show>
        <Show when={fetchNote()}>
          {(note) => (
            <span style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--text-weak-base)" }}>{note()}</span>
          )}
        </Show>
        <Show when={fetched().length > 0}>
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
            <span style={{ "font-size": "var(--kilo-font-size-13)" }}>
              {language.t("provider.custom.models.fetch.found", { count: fetched().length })}
            </span>
            <TextField
              placeholder={language.t("provider.custom.models.fetch.search")}
              value={search()}
              onChange={setSearch}
              aria-label={language.t("provider.custom.models.fetch.search")}
            />
            <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
              <Button
                type="button"
                variant="ghost"
                size="small"
                onClick={() => setPicked(fetched().map((item) => item.id))}
              >
                {language.t("provider.custom.models.fetch.selectAll")}
              </Button>
              <Button type="button" variant="ghost" size="small" onClick={() => setPicked([])}>
                {language.t("provider.custom.models.fetch.deselectAll")}
              </Button>
              <span style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--text-weak-base)" }}>
                {language.t("provider.custom.models.fetch.showing", { shown: shown().length, total: fetched().length })}
              </span>
            </div>
            <div style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
              <For each={shown()}>
                {(item) => (
                  <label
                    style={{
                      display: "flex",
                      "align-items": "center",
                      gap: "8px",
                      cursor: "pointer",
                      "font-size": "var(--kilo-font-size-13)",
                      color: "var(--vscode-foreground)",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={picked().includes(item.id)}
                      onChange={(e) =>
                        setPicked((prev) =>
                          e.currentTarget.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id),
                        )
                      }
                    />
                    {item.name === item.id ? item.id : `${item.name} (${item.id})`}
                  </label>
                )}
              </For>
            </div>
            <div>
              <Button type="button" variant="secondary" onClick={addPicked} disabled={picked().length === 0}>
                {language.t("provider.custom.models.fetch.add", { count: picked().length })}
              </Button>
            </div>
          </div>
        </Show>

        <Show when={errors.model}>
          <span
            role="alert"
            style={{ "font-size": "var(--kilo-font-size-12)", color: "var(--vscode-errorForeground)" }}
          >
            {fieldError("model")}
          </span>
        </Show>
        <div style={{ display: "flex", "flex-direction": "column", gap: "12px" }}>
          <For each={form.models}>
            {(model, i) => (
              <div
                style={{
                  display: "flex",
                  "flex-direction": "column",
                  gap: "8px",
                  padding: "8px",
                  border: "1px solid var(--border-weak-base, var(--vscode-panel-border))",
                  "border-radius": "6px",
                }}
              >
                <div style={{ display: "flex", gap: "8px", "align-items": "flex-end" }}>
                  <div style={{ flex: 1 }}>
                    <TextField
                      label={language.t("settings.providers.llamaCpp.modelID")}
                      description={language.t("settings.providers.llamaCpp.modelIDHint")}
                      value={model.id}
                      onChange={(value) => updateModel(i(), "id", value)}
                      validationState={modelError(i(), "id") ? "invalid" : undefined}
                      error={modelError(i(), "id")}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <TextField
                      label={language.t("settings.providers.llamaCpp.modelName")}
                      value={model.name}
                      onChange={(value) => updateModel(i(), "name", value)}
                      validationState={modelError(i(), "name") ? "invalid" : undefined}
                      error={modelError(i(), "name")}
                    />
                  </div>
                  <IconButton
                    type="button"
                    icon="trash"
                    variant="ghost"
                    disabled={form.models.length < 2}
                    aria-label={language.t("provider.custom.models.remove")}
                    style={{ "margin-bottom": "4px" }}
                    onClick={() => {
                      setForm(
                        "models",
                        produce((draft) => {
                          draft.splice(i(), 1)
                        }),
                      )
                      if (errors.models) {
                        setErrors(
                          "models",
                          produce((draft) => {
                            draft?.splice(i(), 1)
                          }),
                        )
                      }
                    }}
                  />
                </div>
                <div
                  style={{
                    display: "grid",
                    "grid-template-columns": "repeat(auto-fit, minmax(180px, 1fr))",
                    gap: "12px",
                  }}
                >
                  <TextField
                    type="number"
                    min="1"
                    max="2097152"
                    step="1"
                    label={language.t("settings.providers.llamaCpp.context")}
                    value={model.context ?? form.context}
                    onChange={(value) => updateModel(i(), "context", value)}
                    validationState={modelError(i(), "context") ? "invalid" : undefined}
                    error={modelError(i(), "context")}
                  />
                  <TextField
                    type="number"
                    min="1"
                    max="1048576"
                    step="1"
                    label={language.t("settings.providers.llamaCpp.output")}
                    value={model.output ?? form.output}
                    onChange={(value) => updateModel(i(), "output", value)}
                    validationState={modelError(i(), "output") ? "invalid" : undefined}
                    error={modelError(i(), "output")}
                  />
                </div>
                <div
                  style={{
                    display: "grid",
                    "grid-template-columns": "repeat(auto-fit, minmax(140px, 1fr))",
                    gap: "12px",
                  }}
                >
                  <TextField
                    type="number"
                    min="0"
                    max="2"
                    step="0.1"
                    label={language.t("settings.providers.llamaCpp.temperature")}
                    value={model.temperature ?? form.temperature}
                    onChange={(value) => updateModel(i(), "temperature", value)}
                    validationState={modelError(i(), "temperature") ? "invalid" : undefined}
                    error={modelError(i(), "temperature")}
                  />
                  <TextField
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    label={language.t("settings.providers.llamaCpp.topP")}
                    value={model.topP ?? form.topP}
                    onChange={(value) => updateModel(i(), "topP", value)}
                    validationState={modelError(i(), "topP") ? "invalid" : undefined}
                    error={modelError(i(), "topP")}
                  />
                  <TextField
                    type="number"
                    min="1"
                    max="1000"
                    step="1"
                    label={language.t("settings.providers.llamaCpp.topK")}
                    value={model.topK ?? form.topK}
                    onChange={(value) => updateModel(i(), "topK", value)}
                    validationState={modelError(i(), "topK") ? "invalid" : undefined}
                    error={modelError(i(), "topK")}
                  />
                </div>
                <div style={{ display: "flex", gap: "16px", "align-items": "center", "flex-wrap": "wrap" }}>
                  <Switch
                    checked={model.toolCall ?? form.toolCall}
                    onChange={(value) => toggleModel(i(), "toolCall", value)}
                    hideLabel
                  >
                    {language.t("settings.providers.llamaCpp.toolCall")}
                  </Switch>
                  <Switch
                    checked={model.reasoning ?? form.reasoning}
                    onChange={(value) => toggleModel(i(), "reasoning", value)}
                    hideLabel
                  >
                    {language.t("settings.providers.llamaCpp.reasoning")}
                  </Switch>
                  <Switch
                    checked={model.thinking ?? form.thinking}
                    onChange={(value) => toggleModel(i(), "thinking", value)}
                    hideLabel
                  >
                    {language.t("settings.providers.llamaCpp.thinking")}
                  </Switch>
                </div>
              </div>
            )}
          </For>
        </div>
        <div>
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              setForm(
                "models",
                produce((draft) => {
                  draft.push(toModel({ id: "", name: "" }, form))
                }),
              )
            }
          >
            {language.t("provider.custom.models.add")}
          </Button>
        </div>

        <div style={{ display: "flex", "justify-content": "flex-end", gap: "8px", "margin-top": "8px" }}>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={saving.value}>
            {saving.value ? <Spinner /> : language.t("settings.providers.llamaCpp.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

export default LlamaCppDialog
