import { Component, Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { Switch } from "@kilocode/kilo-ui/switch"
import { Card } from "@kilocode/kilo-ui/card"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { Spinner } from "@kilocode/kilo-ui/spinner"
import { TextField } from "@kilocode/kilo-ui/text-field"
import { useVSCode } from "../../context/vscode"
import { useLanguage } from "../../context/language"
import { useConfig } from "../../context/config"
import { useServer } from "../../context/server"
import type { BrowserSettings, SearxngProbeResult } from "../../types/messages"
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
  type SearxngTestState,
} from "./searxng-test"
import SettingsRow from "./SettingsRow"

const Header: Component<{ title: string }> = (props) => (
  <h4
    style={{
      margin: "0 0 12px",
      "padding-bottom": "10px",
      "border-bottom": "1px solid var(--vscode-panel-border)",
      color: "var(--text-base, var(--vscode-foreground))",
      "font-size": "var(--kilo-font-size-18, 18px)",
      "font-weight": 600,
      "line-height": "1.4",
    }}
  >
    {props.title}
  </h4>
)

const BrowserTab: Component = () => {
  const { postMessage, onMessage } = useVSCode()
  const { t } = useLanguage()
  const server = useServer()
  const { config, globalConfig, projectConfig, workspaceConfig, globalDraft, updateGlobalConfig } = useConfig()

  const [settings, setSettings] = createSignal<BrowserSettings>({
    enabled: false,
    useSystemChrome: true,
    headless: false,
  })

  onMount(() => {
    postMessage({ type: "requestBrowserSettings" })
  })

  // Subscribe outside onMount to catch early pushes (per AGENTS.md pattern)
  const unsubscribe = onMessage((msg) => {
    if (msg.type === "browserSettingsLoaded") {
      setSettings(msg.settings)
    }
  })
  onCleanup(unsubscribe)

  const update = (key: keyof BrowserSettings, value: boolean) => {
    setSettings((prev) => ({ ...prev, [key]: value }))
    postMessage({ type: "updateSetting", key: `browserAutomation.${key}`, value })
  }

  const updateWebsearch = (checked: boolean) => {
    updateGlobalConfig({ web_search: checked })
  }

  const searxng = () => globalConfig().searxng ?? {}
  // workspaceConfig is the merged workspace scope; projectConfig is the primary project file.
  // Prefer the merged value when it exists, and fall back for hosts that only send the primary.
  const localSearxng = () => workspaceConfig().searxng ?? projectConfig().searxng
  // A project setting is an override only when it actually sets a field. An empty or
  // partial object must not hide inherited global values.
  const searxngFieldOverridden = (field: "enabled" | "url" | "api_key") => {
    const local = localSearxng()
    return local !== undefined && local[field] !== undefined
  }
  const searxngOverridden = () =>
    searxngFieldOverridden("enabled") || searxngFieldOverridden("url") || searxngFieldOverridden("api_key")
  // Use the fully merged server config, then overlay unsaved global edits. Fields overridden
  // by the workspace keep the merged workspace value because that is what the tool uses.
  const effective = () => effectiveSearxng(config().searxng, globalDraft().searxng, localSearxng())
  const invalidSearxngUrl = () => Boolean(effective().enabled) && !isValidSearxngUrl(effective().url ?? "")

  const [test, setTest] = createSignal<SearxngTestState>(idleSearxngTest())
  const [showDetails, setShowDetails] = createSignal(false)

  const resetTest = () => {
    setShowDetails(false)
    setTest(resetSearxngTest())
  }

  // Another window or a workspace switch can change the effective inputs without remounting.
  // shouldResetSearxngInput ignores the first observation (previous === undefined), so the
  // initial run is a no-op while the first later change still resets. Do not add `defer`:
  // Solid leaves prev unset on a deferred run, which would swallow that first change.
  createEffect(
    on(
      () => ({ url: effective().url, api_key: effective().api_key, workspace: server.workspaceDirectory() }),
      (next, previous) => {
        if (shouldResetSearxngInput(previous, next)) resetTest()
      },
    ),
  )

  const updateSearxng = (patch: { enabled?: boolean; url?: string; api_key?: string }) => {
    if (shouldResetSearxngTest(patch)) resetTest()
    updateGlobalConfig({ searxng: { ...globalConfig().searxng, ...patch } })
  }

  const testUnsubscribe = onMessage((msg) => {
    if (msg.type !== "searxngTested") return
    setTest((state) => finishSearxngTest(state, msg.requestId, msg.result))
  })
  onCleanup(() => {
    resetTest()
    testUnsubscribe()
  })

  const canTest = () => canTestSearxng(effective())
  const busy = () => test().status === "testing"

  const startTest = () => {
    if (busy() || !canTest()) return
    const requestId = nextSearxngRequestId()
    setShowDetails(false)
    setTest(startSearxngTest(requestId))
    postMessage({
      type: "testSearxng",
      requestId,
      url: effective().url ?? "",
      apiKey: effective().api_key,
    })
  }

  const overrideHint = () => overrideKey(searxngFieldOverridden("url"), searxngFieldOverridden("api_key"))

  const successResult = () => {
    const state = test()
    return state.status === "success" ? state.result : undefined
  }
  const errorResult = () => {
    const state = test()
    return state.status === "error" ? state.result : undefined
  }

  const seconds = (result: SearxngProbeResult) => ((result.durationMs ?? 0) / 1000).toFixed(1)

  const overridden = () => projectConfig().web_search !== undefined

  return (
    <div style={{ display: "flex", "flex-direction": "column", gap: "16px" }}>
      {/* Info text */}
      <div
        style={{
          background: "var(--vscode-textBlockQuote-background)",
          border: "1px solid var(--vscode-panel-border)",
          "border-radius": "4px",
          padding: "12px 16px",
        }}
      >
        <p
          style={{
            "font-size": "var(--kilo-font-size-12)",
            color: "var(--vscode-descriptionForeground)",
            margin: 0,
            "line-height": "1.5",
          }}
        >
          {t("settings.webTools.description")}
        </p>
      </div>

      <div>
        <Header title={t("settings.webTools.webSearch.title")} />
        <Card>
          <SettingsRow
            title={t("settings.webTools.webSearch.enable")}
            description={t("settings.webTools.webSearch.description")}
            tag={() => t("settings.config.scope.global")}
            last={!overridden()}
          >
            <Switch checked={globalConfig().web_search ?? false} onChange={updateWebsearch} hideLabel>
              {t("settings.webTools.webSearch.title")}
            </Switch>
          </SettingsRow>
          <Show when={overridden()}>
            <SettingsRow
              title={t("settings.webTools.webSearch.enable")}
              tag={() => t("settings.config.scope.local")}
              last
            >
              <Switch checked={projectConfig().web_search ?? false} disabled hideLabel>
                {`${t("settings.webTools.webSearch.title")} (${t("settings.config.scope.local")})`}
              </Switch>
            </SettingsRow>
          </Show>
        </Card>
      </div>

      <div>
        <Header title={t("settings.webTools.searxng.title")} />
        <Card>
          <SettingsRow
            title={t("settings.webTools.searxng.enable")}
            description={t("settings.webTools.searxng.description")}
            tag={() => t("settings.config.scope.global")}
          >
            <Switch
              checked={searxng().enabled ?? false}
              onChange={(checked: boolean) => updateSearxng({ enabled: checked })}
              hideLabel
            >
              {t("settings.webTools.searxng.title")}
            </Switch>
          </SettingsRow>
          <SettingsRow
            title={t("settings.webTools.searxng.url")}
            description={t("settings.webTools.searxng.url.description")}
          >
            <TextField
              value={searxng().url ?? ""}
              placeholder="http://localhost:8080"
              onChange={(value: string) => updateSearxng({ url: value })}
              hideLabel
              label={t("settings.webTools.searxng.url")}
            />
          </SettingsRow>
          <SettingsRow
            title={t("settings.webTools.searxng.apiKey")}
            description={t("settings.webTools.searxng.apiKey.description")}
            last={!searxngOverridden()}
          >
            <TextField
              type="password"
              value={searxng().api_key ?? ""}
              onChange={(value: string) => updateSearxng({ api_key: value })}
              hideLabel
              label={t("settings.webTools.searxng.apiKey")}
            />
          </SettingsRow>
          <Show when={searxngOverridden()}>
            <SettingsRow
              title={t("settings.webTools.searxng.enable")}
              description={
                searxngFieldOverridden("enabled")
                  ? t("settings.webTools.searxng.localOverride")
                  : t("settings.webTools.searxng.inherited")
              }
              tag={() => t("settings.config.scope.local")}
            >
              <Switch checked={effective().enabled ?? false} disabled hideLabel>
                {`${t("settings.webTools.searxng.title")} (${t("settings.config.scope.local")})`}
              </Switch>
            </SettingsRow>
            <SettingsRow
              title={t("settings.webTools.searxng.url")}
              description={searxngFieldOverridden("url") ? undefined : t("settings.webTools.searxng.inherited")}
              tag={() => t("settings.config.scope.local")}
            >
              <TextField value={effective().url ?? ""} disabled hideLabel label={t("settings.webTools.searxng.url")} />
            </SettingsRow>
            <SettingsRow
              title={t("settings.webTools.searxng.apiKey")}
              description={searxngFieldOverridden("api_key") ? undefined : t("settings.webTools.searxng.inherited")}
              tag={() => t("settings.config.scope.local")}
              last
            >
              <TextField
                type="password"
                value={effective().api_key ?? ""}
                disabled
                hideLabel
                label={t("settings.webTools.searxng.apiKey")}
              />
            </SettingsRow>
          </Show>
          <div
            data-search-label={t("settings.webTools.searxng.test.title")}
            style={{
              display: "flex",
              "flex-direction": "column",
              gap: "8px",
              "padding-top": "12px",
              "border-top": "1px solid var(--border-weak-base)",
            }}
          >
            <Show when={overrideHint()}>
              {(key) => (
                <p
                  style={{
                    margin: 0,
                    color: "var(--vscode-descriptionForeground)",
                    "font-size": "var(--kilo-font-size-12)",
                    "line-height": "1.5",
                  }}
                >
                  {t(`settings.webTools.searxng.test.${key()}`)}
                </p>
              )}
            </Show>
            <div style={{ display: "flex", "align-items": "center", gap: "12px", "flex-wrap": "wrap" }}>
              <div
                style={{
                  display: "flex",
                  "align-items": "center",
                  gap: "6px",
                  "min-height": "34px",
                  flex: "1 1 200px",
                  "min-width": 0,
                  "flex-wrap": "wrap",
                }}
              >
                <div
                  role="status"
                  aria-live="polite"
                  style={{ display: "flex", "align-items": "center", gap: "6px", "min-width": 0 }}
                >
                  <Show when={test().status === "testing"}>
                    <span
                      style={{
                        color: "var(--vscode-descriptionForeground)",
                        "font-size": "var(--kilo-font-size-12)",
                      }}
                    >
                      {t("settings.webTools.searxng.test.testing")}
                    </span>
                  </Show>
                  <Show when={successResult()}>
                    {(result) => (
                      <div style={{ display: "flex", "flex-direction": "column", gap: "2px", "min-width": 0 }}>
                        <span
                          style={{
                            display: "flex",
                            "align-items": "center",
                            gap: "6px",
                            "font-size": "var(--kilo-font-size-12)",
                          }}
                        >
                          <Icon name="circle-check" size="small" />
                          <span>
                            {t("settings.webTools.searxng.test.success", {
                              seconds: seconds(result()),
                              count: result().results ?? 0,
                            })}
                          </span>
                        </span>
                        <Show when={result().topTitle}>
                          {(title) => (
                            <span
                              title={title()}
                              style={{
                                display: "block",
                                "max-width": "100%",
                                overflow: "hidden",
                                "text-overflow": "ellipsis",
                                "white-space": "nowrap",
                                color: "var(--vscode-descriptionForeground)",
                                "font-size": "var(--kilo-font-size-12)",
                              }}
                            >
                              {t("settings.webTools.searxng.test.success.top", { title: title() })}
                            </span>
                          )}
                        </Show>
                        <Show when={shouldShowEnableHint(effective())}>
                          <span
                            style={{
                              color: "var(--vscode-descriptionForeground)",
                              "font-size": "var(--kilo-font-size-12)",
                            }}
                          >
                            {t("settings.webTools.searxng.test.success.disabledHint")}
                          </span>
                        </Show>
                      </div>
                    )}
                  </Show>
                </div>
                <Show when={test().status === "idle" && !canTest()}>
                  <span
                    style={{
                      color: "var(--vscode-descriptionForeground)",
                      "font-size": "var(--kilo-font-size-12)",
                    }}
                  >
                    {t("settings.webTools.searxng.test.disabledHint")}
                  </span>
                </Show>
                <div role="alert" style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": 0 }}>
                  <Show when={errorResult()}>
                    {(result) => (
                      <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "min-width": 0 }}>
                        <div
                          style={{
                            display: "flex",
                            "align-items": "center",
                            gap: "6px",
                            color: "var(--vscode-errorForeground)",
                            "font-size": "var(--kilo-font-size-12)",
                          }}
                        >
                          <Icon name="circle-ban-sign" size="small" />
                          <span>
                            {t(`settings.webTools.searxng.test.${failureKey(result().layer)}`, {
                              status: result().status ?? "",
                            })}
                          </span>
                        </div>
                        <Show when={result().detail}>
                          {(detail) => (
                            <div>
                              <Button
                                variant="ghost"
                                size="small"
                                aria-expanded={showDetails()}
                                aria-controls="searxng-test-details"
                                onClick={() => setShowDetails((value) => !value)}
                              >
                                {showDetails()
                                  ? t("settings.webTools.searxng.test.details.hide")
                                  : t("settings.webTools.searxng.test.details.show")}
                              </Button>
                              <pre
                                id="searxng-test-details"
                                hidden={!showDetails()}
                                style={{
                                  margin: "4px 0 0",
                                  padding: "8px",
                                  "max-height": "120px",
                                  overflow: "auto",
                                  "white-space": "pre-wrap",
                                  "word-break": "break-word",
                                  background: "var(--vscode-textBlockQuote-background)",
                                  border: "1px solid var(--vscode-panel-border)",
                                  "border-radius": "4px",
                                  "font-size": "var(--kilo-font-size-12)",
                                }}
                              >
                                {detail()}
                              </pre>
                            </div>
                          )}
                        </Show>
                      </div>
                    )}
                  </Show>
                </div>
              </div>
              <Button
                variant="secondary"
                disabled={!canTest()}
                aria-disabled={busy() ? "true" : undefined}
                aria-busy={busy() ? "true" : undefined}
                aria-label={t("settings.webTools.searxng.test.title")}
                onClick={() => {
                  if (!busy()) startTest()
                }}
              >
                <Show when={busy()} fallback={<span>{t("settings.webTools.searxng.test.title")}</span>}>
                  <Spinner style={{ width: "12px", height: "12px" }} />
                  <span>{t("settings.webTools.searxng.test.testing")}</span>
                </Show>
              </Button>
            </div>
          </div>
        </Card>
        <Show when={invalidSearxngUrl()}>
          <p
            style={{
              margin: "8px 0 0",
              color: "var(--vscode-errorForeground)",
              "font-size": "var(--kilo-font-size-12)",
              "line-height": "1.5",
            }}
          >
            {t("settings.webTools.searxng.missingUrl")}
          </p>
        </Show>
      </div>

      <div>
        <Header title={t("settings.webTools.browserAutomation")} />
        <p
          style={{
            margin: "0 0 12px",
            color: "var(--vscode-descriptionForeground)",
            "font-size": "var(--kilo-font-size-12)",
            "line-height": "1.5",
          }}
        >
          {t("settings.browser.description")}
        </p>
        <Card>
          {/* Enable toggle */}
          <SettingsRow
            title={t("settings.browser.enable.title")}
            description={t("settings.browser.enable.description")}
          >
            <Switch checked={settings().enabled} onChange={(checked: boolean) => update("enabled", checked)} hideLabel>
              {t("settings.browser.enable.title")}
            </Switch>
          </SettingsRow>

          {/* Use System Chrome */}
          <SettingsRow
            title={t("settings.browser.systemChrome.title")}
            description={t("settings.browser.systemChrome.description")}
          >
            <Switch
              checked={settings().useSystemChrome}
              onChange={(checked: boolean) => update("useSystemChrome", checked)}
              hideLabel
            >
              {t("settings.browser.systemChrome.title")}
            </Switch>
          </SettingsRow>

          {/* Headless mode */}
          <SettingsRow
            title={t("settings.browser.headless.title")}
            description={t("settings.browser.headless.description")}
            last
          >
            <Switch
              checked={settings().headless}
              onChange={(checked: boolean) => update("headless", checked)}
              hideLabel
            >
              {t("settings.browser.headless.title")}
            </Switch>
          </SettingsRow>
        </Card>
      </div>
    </div>
  )
}

export default BrowserTab
