import assert from "node:assert/strict"
import type { JSX } from "solid-js"
import type { ExtensionMessage, SessionInfo, WebviewMessage } from "../../webview-ui/src/types/messages"
import { harness } from "./comment-harness"

const { root, mount, wait, sent } = await harness<WebviewMessage>()
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { ServerProvider } = await import("../../webview-ui/src/context/server")
const { ProviderProvider } = await import("../../webview-ui/src/context/provider")
const { ConfigProvider } = await import("../../webview-ui/src/context/config")
const { NotificationsProvider } = await import("../../webview-ui/src/context/notifications")
const { SessionProvider, useSession } = await import("../../webview-ui/src/context/session")
const { RevertBanner } = await import("../../webview-ui/src/components/chat/RevertBanner")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const view = { value: undefined as ReturnType<typeof useSession> | undefined }
const Probe = () => {
  view.value = useSession()
  return null
}

const shell = (children: () => JSX.Element) => (
  <DialogProvider>
    <ServerProvider>
      <ProviderProvider>
        <ConfigProvider>
          <NotificationsProvider>{children()}</NotificationsProvider>
        </ConfigProvider>
      </ProviderProvider>
    </ServerProvider>
  </DialogProvider>
)

const release = mount(() =>
  shell(() => (
    <SessionProvider>
      <Probe />
      <RevertBanner />
    </SessionProvider>
  )),
)

const emit = async (message: ExtensionMessage) => {
  post(message)
  await wait()
}

const notice = () => root.querySelector<HTMLElement>(".revert-banner-notice.revert-banner-goal")
const resume = () => root.querySelector<HTMLButtonElement>('button[data-action="revert-goal-resume"]')
const sends = () =>
  sent.filter(
    (message): message is Extract<WebviewMessage, { type: "sendCommand" }> =>
      message.type === "sendCommand" && message.command === "goal" && message.arguments === "resume",
  )

const info = (goal: SessionInfo["goal"], revert: SessionInfo["revert"]): SessionInfo => ({
  id: "goal-session",
  title: "Goal recovery",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  goal,
  revert,
})

try {
  await wait()
  await emit({ type: "connectionState", state: "connected" })
  await emit({ type: "agentsLoaded", agents: [{ name: "code" }], allAgents: [{ name: "code" }], defaultAgent: "code" })
  await emit({
    type: "providersLoaded",
    providers: {
      kilo: {
        id: "kilo",
        name: "Kilo",
        models: { "kilo-auto/free": { id: "kilo-auto/free", name: "Kilo Auto" } },
      },
    },
    connected: ["kilo"],
    defaults: {},
    organizationId: null,
    ready: true,
    defaultSelection: { providerID: "kilo", modelID: "kilo-auto/free" },
    authMethods: {},
    authStates: {},
  })
  await emit({
    type: "sessionsLoaded",
    sessions: [info({ text: "Finish recovery", active: false, status: "paused" }, { messageID: "m-revert" })],
  })
  const session = view.value
  assert(session, "Session probe did not run")
  session.selectSession("goal-session")
  await wait()

  const visible = notice()
  assert(visible, "paused Goal notice is visible in the Revert banner")
  const text = visible.textContent ?? ""
  assert(text.includes("Goal"), `notice shows the Goal label: ${text}`)
  assert(text.includes("Paused"), `notice shows the paused state: ${text}`)
  assert(text.includes("Finish recovery"), `notice shows the Goal text: ${text}`)
  const button = resume()
  assert(button, "Resume button is rendered")
  assert.equal(button.textContent?.trim(), "Resume")
  assert.equal(button.disabled, false, "Resume is enabled while connected")

  button.click()
  await wait()
  const sentResume = sends()
  assert.equal(sentResume.length, 1, "clicking Resume sends the goal resume command")
  assert.equal(sentResume[0]!.sessionID, "goal-session")
  assert.equal(sentResume[0]!.command, "goal")
  assert.equal(sentResume[0]!.arguments, "resume")

  await emit({ type: "connectionState", state: "disconnected" })
  assert(notice(), "notice stays visible while disconnected")
  const offline = resume()
  assert(offline, "Resume button stays rendered while disconnected")
  assert.equal(offline.disabled, true, "Resume is disabled while disconnected")
  const before = sends().length
  offline.click()
  await wait()
  assert.equal(sends().length, before, "clicking a disabled Resume sends nothing")

  await emit({ type: "connectionState", state: "connected" })
  await emit({
    type: "sessionUpdated",
    session: { id: "goal-session", goal: { text: "Finish recovery", active: false, status: "blocked" } },
  })
  assert(notice()?.textContent?.includes("Blocked"), "blocked Goal shows the Blocked state")
  await emit({
    type: "sessionUpdated",
    session: { id: "goal-session", goal: { text: "Finish recovery", active: false } },
  })
  assert(notice()?.textContent?.includes("Paused"), "omitted Goal status is treated as paused")
  await emit({
    type: "sessionUpdated",
    session: { id: "goal-session", goal: { text: "Finish recovery", active: true, status: "active" } },
  })
  assert.equal(notice(), null, "active Goal hides the recovery notice")
  await emit({
    type: "sessionUpdated",
    session: { id: "goal-session", goal: { text: "Finish recovery", active: false, status: "complete" } },
  })
  assert.equal(notice(), null, "complete Goal hides the recovery notice")
  await emit({ type: "sessionUpdated", session: { id: "goal-session", goal: null } })
  assert.equal(notice(), null, "absent Goal hides the recovery notice")
  assert(root.querySelector(".revert-banner"), "revert banner itself stays rendered")
} finally {
  release()
}
