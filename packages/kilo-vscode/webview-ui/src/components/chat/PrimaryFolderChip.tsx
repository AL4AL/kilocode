import { createMemo, Show } from "solid-js"
import type { WorkspaceScopeMessage } from "../../types/messages/extension-messages"
import { useLanguage } from "../../context/language"

/**
 * Passive workspace line above the prompt. In a multi-folder window it names every open folder (hover shows
 * all paths); there is nothing to choose, so it is not interactive. A viewed session whose folder left the
 * window shows the removed-folder banner instead.
 */
export const PrimaryFolderChip = (props: { scope?: WorkspaceScopeMessage }) => {
  const language = useLanguage()
  const gone = createMemo(() => props.scope?.removed)
  const line = createMemo(() => {
    const folders = props.scope?.folders ?? []
    return folders.length > 1 ? folders.map((folder) => folder.label).join(" · ") : undefined
  })

  return (
    <Show when={gone() || line()}>
      <div class="workspace-folder-row">
        <Show
          when={gone()}
          fallback={
            <span class="workspace-folder-chip" title={(props.scope?.folders ?? []).map((f) => f.path).join("\n")}>
              {line()}
            </span>
          }
        >
          {(folder) => (
            <span class="workspace-folder-banner" role="status">
              {language.t("session.workspaceScope.removed", { folder: folder().label })}
            </span>
          )}
        </Show>
      </div>
    </Show>
  )
}
