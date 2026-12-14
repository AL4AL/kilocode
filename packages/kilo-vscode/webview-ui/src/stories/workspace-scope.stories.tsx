import { PrimaryFolderChip } from "../components/chat/PrimaryFolderChip"
import type { WorkspaceScopeMessage } from "../types/messages/extension-messages"

const folders = [
  { name: "alpha", label: "alpha", path: "/work/alpha" },
  { name: "beta", label: "beta", path: "/work/beta" },
]

export default {
  title: "Chat/Workspace scope",
  component: PrimaryFolderChip,
}

export const SingleFolder = () => (
  <PrimaryFolderChip
    scope={
      {
        type: "workspaceScope",
        folders: [folders[0]!],
        primary: "/work/alpha",
        mode: "draft",
      } satisfies WorkspaceScopeMessage
    }
  />
)

export const MultiFolderDraft = () => (
  <PrimaryFolderChip
    scope={{ type: "workspaceScope", folders, primary: "/work/alpha", mode: "draft" } satisfies WorkspaceScopeMessage}
  />
)

export const MultiFolderSession = () => (
  <PrimaryFolderChip
    scope={{ type: "workspaceScope", folders, primary: "/work/beta", mode: "session" } satisfies WorkspaceScopeMessage}
  />
)

export const RemovedFolder = () => (
  <PrimaryFolderChip
    scope={
      {
        type: "workspaceScope",
        folders,
        primary: "/work/gone",
        mode: "removed",
        removed: { name: "gone", label: "gone", path: "/work/gone" },
      } satisfies WorkspaceScopeMessage
    }
  />
)
