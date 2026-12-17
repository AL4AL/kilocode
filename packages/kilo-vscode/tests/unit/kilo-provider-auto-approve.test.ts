import { describe, expect, test } from "bun:test"
import { KiloProvider } from "../../src/KiloProvider"
import type { AutoApproveController } from "../../src/commands/toggle-auto-approve"

function setup() {
  const provider = new KiloProvider({} as never, {} as never, { projectDirectory: "/repo" } as never)
  const state = provider as unknown as {
    webview: { postMessage: (message: unknown) => Promise<boolean> }
    connectionState: "connecting" | "connected" | "disconnected" | "error"
    contextSessionID?: string
    autoApproveBridge: { handle(msg: Record<string, unknown>): Promise<unknown>; dispose(): void }
    trackDirectory(sessionId: string, dir: string): void
  }
  state.webview = { postMessage: async () => true }
  state.connectionState = "connected"
  const seen: Array<string | null | undefined> = []
  const ctrl: AutoApproveController = {
    active: () => false,
    state: async (dir) => {
      seen.push(dir)
      return { active: false }
    },
    approve: async () => false,
    toggle: async () => false,
    onChange: () => ({ dispose: () => undefined }),
  }
  provider.setAutoApproveController(ctrl)
  return { provider, state, seen }
}

describe("KiloProvider auto-approve state refresh", () => {
  test("resolves the workspace directory for a restored session with no tracked directory", async () => {
    const { state, seen } = setup()

    await state.autoApproveBridge.handle({ type: "requestAutoApproveState", sessionID: "ses_restored" })

    expect(seen).toEqual(["/repo"])
  })

  test("refreshes the state when the active session's directory is learned", async () => {
    const { state, seen } = setup()
    state.contextSessionID = "ses_active"
    await state.autoApproveBridge.handle({ type: "requestAutoApproveState", sessionID: "ses_active" })
    expect(seen).toEqual(["/repo"])

    state.trackDirectory("ses_active", "/repo/.kilo/worktrees/feature")
    await Promise.resolve()

    expect(seen).toEqual(["/repo", "/repo/.kilo/worktrees/feature"])
  })
})
