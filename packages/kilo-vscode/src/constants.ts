export const EXTENSION_PUBLISHER = "al4al"
export const EXTENSION_NAME = "monster-coding-agent"
export const EXTENSION_ID = `${EXTENSION_PUBLISHER}.${EXTENSION_NAME}` as const
export const EXTENSION_DISPLAY_NAME = "Monster Coding Agent"

/** Must match `contributes.views` webview id and `registerWebviewViewProvider` viewType. */
export const SIDEBAR_VIEW_ID = "kilo-code-surge.SidebarProvider"
