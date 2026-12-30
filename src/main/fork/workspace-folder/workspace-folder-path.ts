// BAD-678 (FORK.md "Turn checkpoints", "Command guards"): the folder an agent's workspace id names
// on this host, for fork features keyed by a status row's or hook's workspace id. A worktree id
// names its path; a `folder:<id>` folder workspace is looked up the way a terminal's start folder
// is. Keep electron out of this file.
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { resolveTerminalWorkspacePath } from '../../../shared/shell/launch/terminal-startup-cwd'
import { isFloatingWorkspaceId } from '../../../shared/workspace/identity/floating-workspace-worktree'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'

export type ForkWorkspaceFolderStore = {
  getFolderWorkspace?: (id: string) => FolderWorkspace | undefined
  getProjectGroups?: () => ProjectGroup[]
  /** The rest is for moved agents (BAD-2244, `moved-agents/moved-agent-place.ts`). */
  getRepos?: () => readonly Repo[]
  getAllWorktreeMetaForHost?: (hostId: ExecutionHostId) => Readonly<Record<string, unknown>>
  getWorkspaceSession?: (
    hostId?: ExecutionHostId
  ) => Pick<WorkspaceSessionState, 'tabsByWorktree' | 'terminalLayoutsByTabId'> | undefined
}

export type ForkWorkspaceFolderRuntime = {
  parts: {
    host: { requireStore: () => ForkWorkspaceFolderStore }
  }
}

let runtime: ForkWorkspaceFolderRuntime | null = null

/** Points the lookup at this host's store; until then a folder workspace resolves to nothing. */
export function installForkWorkspaceFolders(next: ForkWorkspaceFolderRuntime | null): void {
  runtime = next
}

export function forkWorkspaceFolderStore(): ForkWorkspaceFolderStore | null {
  return runtime?.parts.host.requireStore() ?? null
}

function localFolderOf(folderWorkspaceId: string): string | null {
  try {
    const store = runtime?.parts.host.requireStore()
    const folder = store?.getFolderWorkspace?.(folderWorkspaceId)
    if (!folder?.folderPath || isWslUncPath(folder.folderPath)) {
      return null
    }
    const host = getFolderWorkspaceHostId(folder, store?.getProjectGroups?.() ?? [])
    return host === LOCAL_EXECUTION_HOST_ID ? folder.folderPath : null
  } catch {
    return null
  }
}

/**
 * The folder on this host that `workspaceId` (a worktree id or `folder:<id>`) works in; null when
 * none resolves, as for an unknown folder workspace or one on an SSH host or in a WSL distro.
 */
export function forkLocalWorkspaceFolder(workspaceId: string | null | undefined): string | null {
  const path = resolveTerminalWorkspacePath(workspaceId ?? undefined, localFolderOf)
  return path && path.length > 0 ? path : null
}

/** A chat's workspace and its folder on this computer (BAD-1121's agent read, BAD-1126's feed). */
export function forkChatWorkspace(
  record: Pick<AgentSessionConversationView, 'location' | 'launchDirectory'>
): { id: string; path: string | null } | null {
  const { location, launchDirectory } = record
  if (!location.workspaceId) {
    return null
  }
  // A path on an SSH host is not a folder here; its id still says where the chat ran.
  const path =
    location.executionHostId !== LOCAL_EXECUTION_HOST_ID
      ? null
      : isFloatingWorkspaceId(location.workspaceId)
        ? (launchDirectory ?? null)
        : forkLocalWorkspaceFolder(location.workspaceId)
  return { id: location.workspaceId, path }
}
