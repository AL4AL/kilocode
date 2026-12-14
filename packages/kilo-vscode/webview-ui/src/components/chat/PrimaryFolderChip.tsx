import { type Component, Show } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { useLanguage } from "../../context/language"
import type { WorkspaceScopeMessage } from "../../types/messages"

interface Props {
  scope: WorkspaceScopeMessage | undefined
  onPick: () => void
}

// Primary-folder chip above the prompt box. Shown only in multi-root windows: a draft
// offers the folder picker, a task shows its fixed primary, and a removed folder banners
// until the folder returns. Single-folder windows never see it.
export const PrimaryFolderChip: Component<Props> = (props) => {
  const language = useLanguage()
  const shown = () => {
    const scope = props.scope
    if (!scope) return false
    return scope.mode === "removed" || scope.mode === "unresolved" || (scope.folders?.length ?? 0) > 1
  }
  const gone = () => (props.scope?.mode === "removed" ? props.scope.removed : undefined)
  const draft = () => {
    const scope = props.scope
    if (scope?.mode !== "draft" || !scope.folders || scope.folders.length <= 1) return undefined
    return scope
  }
  const name = (scope: WorkspaceScopeMessage) =>
    scope.folders?.find((folder) => folder.path === scope.primary)?.label ?? scope.primary?.split("/").at(-1)

  return (
    <Show when={shown()}>
      <Show
        when={gone()}
        fallback={
          <Show
            when={() => props.scope?.mode === "unresolved"}
            fallback={
              <Show when={() => props.scope?.mode === "session" && props.scope?.primary}>
                <span class="workspace-folder-chip" aria-label={props.scope?.primary} title={props.scope?.primary}>
                  {name(props.scope!)}
                </span>
              </Show>
            }
          >
            <div class="workspace-folder-row">
              <Button
                variant="ghost"
                size="small"
                class="workspace-folder-chip workspace-folder-chip--warn"
                aria-label={language.t("session.workspaceScope.choose")}
                onClick={() => props.onPick()}
              >
                {language.t("session.workspaceScope.choose")}
                <Icon name="chevron-down" size="small" />
              </Button>
            </div>
          </Show>
        }
      >
        {(folder) => (
          <div class="workspace-folder-banner" role="alert">
            {language.t("session.workspaceScope.removed", { folder: folder().label })}
          </div>
        )}
      </Show>
      <Show when={draft()}>
        {(scope) => (
          <div class="workspace-folder-row">
            <Button
              variant="ghost"
              size="small"
              class="workspace-folder-chip"
              aria-label={language.t("session.workspaceScope.primary", { folder: scope().primary ?? "" })}
              title={scope().primary}
              onClick={() => props.onPick()}
            >
              {name(scope())}
              <Icon name="chevron-down" size="small" />
            </Button>
          </div>
        )}
      </Show>
    </Show>
  )
}
