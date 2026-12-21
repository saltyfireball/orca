// BAD-1959 (FORK.md "File replies to chat apps stay in the workspace"): upstream's connector.reply
// reads every path a reply names in the app process and posts it to Telegram, Feishu or Lark or
// iMessage. A path that, symlinks resolved, is inside neither the chat's workspace nor Orca's
// attachments folder (where files the chat received are kept) waits for a person; the window's
// own call goes at once. The send then uses the resolved paths, not the names the agent gave.
// BAD-2000: every chat's files share the one attachments folder, so a file there goes without a
// person only when the replying chat itself claims it (a file it received or was given); another
// chat's file waits for a person like a path outside the workspace.
import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { chatPaneKeySessionId } from '../../../shared/agent-session/view/chat-pane-address'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { getAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { forkRequirePairingPerson, type GateContext } from '../pairing-person/pairing-person-gate'

type FileOutRuntime = {
  listFolderWorkspaces: () => readonly Pick<
    FolderWorkspace,
    'id' | 'folderPath' | 'connectionId' | 'taskFolderExtraRoots'
  >[]
}

type OutFile = { path: string; name: string }

/** The folders a chat's files may come from without a person: its workspace on this host (a
 *  folder workspace's folder and extra roots, or a checkout's path). */
function workspaceRoots(runtime: FileOutRuntime, worktreeId: string): string[] {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    const folder = runtime
      .listFolderWorkspaces()
      .find((entry) => entry.id === scope.folderWorkspaceId && !entry.connectionId)
    return folder ? [folder.folderPath, ...(folder.taskFolderExtraRoots ?? [])] : []
  }
  const id = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
  const path = splitWorktreeIdForFilesystem(id)?.worktreePath
  return path && isAbsolute(path) ? [path] : []
}

async function real(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/** Whether `path` (resolved) is a file in the attachments folder that `sessionId`'s chat claims. */
async function ownAttachment(path: string, sessionId: string | null): Promise<boolean> {
  const store = getAgentSessionAttachmentStore()
  const root = store && (await real(store.rootDir))
  if (!store || !root || !sessionId || !inside(root, path)) {
    return false
  }
  // The store parses paths under its own root name, which may differ from the resolved one.
  const claimed = await store.claimingSessions(join(store.rootDir, relative(root, path)))
  return claimed.includes(sessionId)
}

/** Each file with its resolved path, after a person's yes for any outside the chat's roots and its
 *  own attachments. A path that does not resolve is passed on as given, for the send's own "file
 *  not found". */
export async function forkConnectorFilesOut(
  ctx: GateContext & { runtime: FileOutRuntime },
  target: { worktreeId: string; place?: string },
  files: readonly OutFile[],
  paneKey: string
): Promise<OutFile[]> {
  const sessionId = chatPaneKeySessionId(paneKey)
  const roots = (
    await Promise.all(workspaceRoots(ctx.runtime, target.worktreeId).map(real))
  ).filter((root): root is string => !!root)
  const resolved = await Promise.all(
    files.map(async (file) => ({ file, path: await real(file.path) }))
  )
  const outside: typeof resolved = []
  for (const entry of resolved) {
    const { path } = entry
    if (path === null || roots.some((root) => inside(root, path))) {
      continue
    }
    if (!(await ownAttachment(path, sessionId))) {
      outside.push(entry)
    }
  }
  if (outside.length > 0) {
    const listed = outside
      .slice(0, 5)
      .map(({ file, path }) => (path === file.path ? path : `${file.path} (which is ${path})`))
      .join(', ')
    const more = outside.length > 5 ? ` and ${outside.length - 5} more` : ''
    await forkRequirePairingPerson(
      ctx,
      'connector-file-out',
      { transportAgent: 'the orca CLI on this host, sending a chat reply with files' },
      `Send ${listed}${more} to ${target.place ?? 'a chat app'}. Outside the chat's workspace and its own files in Orca's attachments folder.`.slice(
        0,
        1200
      )
    )
  }
  return resolved.map(({ file, path }) => ({ name: file.name, path: path ?? file.path }))
}
