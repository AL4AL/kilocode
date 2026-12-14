/**
 * Project directory resolution for standalone panels (Settings, Profile, Marketplace).
 *
 * ## Why this exists
 *
 * The sidebar KiloProvider always uses `getWorkspaceDirectory()`, which returns
 * `workspaceFolders[0]`. That works because the sidebar is tied to the window
 * and there's an implicit "current workspace" context.
 *
 * Standalone editor panels (opened via SettingsEditorProvider) don't have that
 * implicit context. In a **multi-root workspace** — where VS Code has multiple
 * folders open (e.g. `/repo-a` and `/repo-b`) — we can't just pick
 * `workspaceFolders[0]` because the user may intend to install a marketplace
 * item into `/repo-b`, not `/repo-a`.
 *
 * The resolution strategy is:
 *
 * 1. If the user has a file open in an editor, use that file's workspace folder.
 *    This is the strongest signal of which project they're working in.
 *
 * 2. If there's exactly one workspace folder, use it. There's no ambiguity.
 *
 * 3. If there are multiple folders and no active editor, return `null` to
 *    **disable project-scope operations** (e.g. marketplace installs default
 *    to global scope). This prevents silently writing config into the wrong project.
 *
 * ## How KiloProvider uses this
 *
 * Each KiloProvider instance can receive an explicit `projectDirectory` via
 * `KiloProviderOptions`. When set:
 *
 * - A string value overrides the workspace directory for project-scoped operations
 * - `null` explicitly disables project scope (forces global-only)
 * - `undefined` (default, used by the sidebar) falls through to `getWorkspaceDirectory()`
 */

export interface WorkspaceFolderLike {
  uri: { fsPath: string; scheme?: string }
}

/**
 * Resolve the project directory for a standalone panel based on the active
 * editor and available workspace folders. See module docs for the strategy.
 */
export function resolvePanelProjectDirectory(
  active: string | undefined,
  folders: readonly WorkspaceFolderLike[] | undefined,
): string | null {
  if (active) return active
  if (folders?.length === 1) return folders[0].uri.fsPath
  return null
}

/**
 * Resolve the effective project directory for a KiloProvider instance.
 *
 * @param override - Explicit directory from KiloProviderOptions. `undefined`
 *   means "not set" (fall through), `null` means "disable project scope",
 *   and a string is a direct override.
 * @param fallback - Callback to get the default workspace directory (typically
 *   `getWorkspaceDirectory(sessionId)` from KiloProvider).
 */
export function resolveProjectDirectory(
  override: string | null | undefined,
  fallback: () => string,
): string | undefined {
  if (override !== undefined) return override ?? undefined
  return fallback()
}

/**
 * Canonical form for folder comparison: fold backslashes, drop `.`/`..`
 * segments lexically, and strip trailing separators (except the root).
 * Symlinks are the host's job (realpath); this keeps the resolver pure.
 */
export function canon(dir: string): string {
  const parts: string[] = []
  for (const part of dir.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  const joined = parts.join("/")
  if (dir.startsWith("/") || dir.startsWith("\\")) return `/${joined}`
  return joined === "" ? dir : joined
}

/** Only local file folders can ever be a primary; remote/virtual roots are excluded here so no caller resolves one by accident. */
export function fileFolders(folders: readonly WorkspaceFolderLike[] | undefined): WorkspaceFolderLike[] {
  if (!folders) return []
  return folders.filter((folder) => folder.uri.fsPath && (folder.uri.scheme ?? "file") === "file")
}

/** Canonical, de-duplicated local folder paths in workspace order. */
export function dirsOf(folders: readonly WorkspaceFolderLike[] | undefined): string[] {
  return [...new Set(fileFolders(folders).map((folder) => canon(folder.uri.fsPath)))]
}

function hit(dir: string | undefined, dirs: readonly string[]): string | undefined {
  if (!dir) return undefined
  const target = canon(dir)
  return dirs.find((entry) => entry === target)
}

/**
 * Resolve the primary folder for a NEW task. Order: explicit pick, active
 * editor's folder, persisted last-used, then the only folder. `undefined`
 * means UNRESOLVED — with several folders open and no signal, picking
 * `dirs[0]` would silently bind the new task (and its config) to a folder
 * the user may not mean. Existing sessions never come through here; their
 * tracked directory is fixed for life.
 */
export function resolvePrimary(input: {
  pick?: string
  active?: string
  saved?: string
  dirs: readonly string[]
}): string | undefined {
  return (
    hit(input.pick, input.dirs) ??
    hit(input.active, input.dirs) ??
    hit(input.saved, input.dirs) ??
    (input.dirs.length === 1 ? input.dirs.at(0) : undefined)
  )
}

/** Folder name for chips/pickers; same-name roots gain parent segments until distinct. */
export function label(dir: string, dirs: readonly string[]): string {
  const target = canon(dir)
  const parts = target.split("/").filter(Boolean)
  if (parts.length === 0) return target
  const name = (value: string, count: number) => canon(value).split("/").filter(Boolean).slice(-count).join("/")
  let count = 1
  while (count < parts.length && dirs.filter((entry) => name(entry, count) === name(target, count)).length > 1) {
    count++
  }
  return name(target, count)
}
