// Moved agents (FORK.md, BAD-2244): the workspace an agent works in when it is not the one it is
// filed under. A drag files a terminal or chat elsewhere and marks its panes (`movedPtyIdsByLeafId`);
// the folder it runs in stays. Turn checkpoints and the command guard act on files, so they ask here.
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { getRepoMainWorktreeId } from '#shared/worktree/id'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  forkLocalWorkspaceFolder,
  forkWorkspaceFolderStore
} from '../workspace-folder/workspace-folder-path'
import { forkMovedChatRecord } from './moved-agent-chats-slot'

export type AgentPlace = {
  workspaceId: string
  folder: string
}

/** The workspaces of this host by id: its checkouts and every worktree Orca still has a record of. */
function knownWorkspaceIds(): string[] {
  const store = forkWorkspaceFolderStore()
  return [
    ...(store?.getRepos?.() ?? [])
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map(getRepoMainWorktreeId),
    ...Object.keys(store?.getAllWorktreeMetaForHost?.(LOCAL_EXECUTION_HOST_ID) ?? {})
  ]
}

/** The known workspace with the deepest folder that holds `folder`. */
function workspaceHolding(folder: string): AgentPlace | null {
  let best: AgentPlace | null = null
  for (const workspaceId of knownWorkspaceIds()) {
    const root = forkLocalWorkspaceFolder(workspaceId)
    if (root && isPathInsideOrEqual(root, folder) && root.length > (best?.folder.length ?? 0)) {
      best = { workspaceId, folder: root }
    }
  }
  return best
}

/** The workspace the terminal was started in; null once it was removed, when a restart opens elsewhere. */
function originOf(ptyId: string): AgentPlace | null {
  const workspaceId = parsePtySessionId(ptyId).worktreeId
  const folder = forkLocalWorkspaceFolder(workspaceId)
  return workspaceId &&
    folder &&
    (parseWorkspaceKey(workspaceId)?.type === 'folder' || knownWorkspaceIds().includes(workspaceId))
    ? { workspaceId, folder }
    : null
}

function outside(filedId: string, folder: string): boolean {
  const filed = forkLocalWorkspaceFolder(filedId)
  return filed === null || !isPathInsideOrEqual(filed, folder)
}

function terminalPlace(tabId: string, leafId: string, filedId: string): AgentPlace | null {
  const session = forkWorkspaceFolderStore()?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const moved = session?.terminalLayoutsByTabId?.[tabId]?.movedPtyIdsByLeafId
  if (!moved || Object.keys(moved).length === 0) {
    return null
  }
  const startupCwd = session?.tabsByWorktree?.[filedId]?.find((tab) => tab.id === tabId)?.startupCwd
  const movedPty = moved[leafId]
  if (!movedPty) {
    // A pane split off after the move opens in the tab's folder.
    return startupCwd && outside(filedId, startupCwd) ? workspaceHolding(startupCwd) : null
  }
  const origin = originOf(movedPty)
  // A terminal restarted between two moves names the workspace in the middle; its tab's folder does not.
  const place =
    startupCwd && !(origin && isPathInsideOrEqual(origin.folder, startupCwd))
      ? (workspaceHolding(startupCwd) ?? origin)
      : origin
  return place && outside(filedId, place.folder) ? place : null
}

/** Where a chat with this start folder works, when that is another workspace than it is filed under. */
export function forkMovedChatPlace(filedId: string, folder: string): AgentPlace | null {
  return outside(filedId, folder) ? workspaceHolding(folder) : null
}

/**
 * The workspace the pane's agent works in, when it was moved away from it; null for an agent that
 * was never moved, or whose folder cannot be told: the filed workspace then stands, as before.
 */
export function forkMovedAgentPlace(
  paneKey: string,
  filedId: string | null | undefined
): AgentPlace | null {
  const at = paneKey.indexOf(':')
  if (at <= 0 || !filedId) {
    return null
  }
  try {
    const tabId = paneKey.slice(0, at)
    const sessionId = structuredAgentSessionIdOfTab(tabId)
    if (sessionId === null) {
      return terminalPlace(tabId, paneKey.slice(at + 1), filedId)
    }
    const record = forkMovedChatRecord(sessionId)
    return record?.launchDirectory && record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
      ? forkMovedChatPlace(filedId, record.launchDirectory)
      : null
  } catch (error) {
    console.warn('[fork-moved-agents] could not tell where an agent works', error)
    return null
  }
}
