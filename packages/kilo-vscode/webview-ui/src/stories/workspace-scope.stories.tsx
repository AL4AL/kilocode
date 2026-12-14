/** @jsxImportSource solid-js */
import type { Meta, StoryObj } from "storybook-solidjs-vite"
import { StoryProviders } from "./StoryProviders"
import { PrimaryFolderChip } from "../components/chat/PrimaryFolderChip"
import type { WorkspaceScopeMessage } from "../types/messages"

const meta: Meta = {
  title: "Chat/Workspace scope",
  parameters: { layout: "fullscreen" },
}
export default meta
type Story = StoryObj

const folders = [
  { name: "frontend", label: "frontend", path: "/workspace/frontend" },
  { name: "backend", label: "backend", path: "/workspace/backend" },
]

function Chip(props: { scope: WorkspaceScopeMessage }) {
  return (
    <StoryProviders noPadding>
      <div style={{ padding: "16px" }}>
        <PrimaryFolderChip scope={props.scope} onPick={() => {}} />
      </div>
    </StoryProviders>
  )
}

export const SingleFolder: Story = {
  render: () => (
    <Chip
      scope={{ type: "workspaceScope", folders: [folders.at(0)!], primary: "/workspace/frontend", mode: "draft" }}
    />
  ),
}

export const DraftPrimary: Story = {
  render: () => <Chip scope={{ type: "workspaceScope", folders, primary: "/workspace/backend", mode: "draft" }} />,
}

export const Unresolved: Story = {
  render: () => <Chip scope={{ type: "workspaceScope", folders, mode: "unresolved" }} />,
}

export const SessionPrimary: Story = {
  render: () => <Chip scope={{ type: "workspaceScope", folders, primary: "/workspace/frontend", mode: "session" }} />,
}

export const RemovedFolder: Story = {
  render: () => (
    <Chip
      scope={{
        type: "workspaceScope",
        folders: [folders.at(1)!],
        primary: "/workspace/frontend/api",
        mode: "removed",
        removed: { name: "api", label: "frontend/api", path: "/workspace/frontend/api" },
      }}
    />
  ),
}
