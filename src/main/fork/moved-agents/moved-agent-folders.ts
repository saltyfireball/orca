// Moved agents (FORK.md, BAD-2213): since upstream v1.4.327 a person can drag a chat or a terminal to
// another workspace. It is filed there, but goes on working in the folder it started in, so a cleanup
// that asks only who is filed under a workspace would delete that folder from under it.
import { isAbsolute, relative, sep } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { peekOpenedAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'

export type FiledAgentFolder = { workspaceId: string; folder: string }

type TabStore = {
  getWorkspaceSessionHostIds?: () => readonly string[]
  getWorkspaceSession?: (hostId?: never) => {
    tabsByWorktree?: Readonly<Record<string, readonly { startupCwd?: string }[]>>
  }
}

type ChatStore = Pick<
  NonNullable<ReturnType<typeof peekOpenedAgentSessionRecordStore>>,
  'listVisibleSessionIds' | 'listBackgroundSessionIds' | 'getRecord'
>

/** The folder each open terminal tab and each chat nobody closed starts in, with the workspace it is filed under. */
export function forkFiledAgentFolders(
  store: unknown,
  chats: ChatStore | null | undefined = peekOpenedAgentSessionRecordStore()
): FiledAgentFolder[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both members are optional, and called only when there.
  const sessions = store as TabStore | null | undefined
  const tabs = (sessions?.getWorkspaceSessionHostIds?.() ?? []).flatMap((hostId) =>
    Object.entries(sessions?.getWorkspaceSession?.(hostId as never)?.tabsByWorktree ?? {}).flatMap(
      ([workspaceId, filed]) =>
        filed.flatMap(({ startupCwd }) => (startupCwd ? [{ workspaceId, folder: startupCwd }] : []))
    )
  )
  const open = chats
    ? new Set([...chats.listVisibleSessionIds(), ...chats.listBackgroundSessionIds()])
    : []
  const launched = [...open].flatMap((sessionId) => {
    const record = chats?.getRecord(sessionId)
    return record?.launchDirectory && record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
      ? [{ workspaceId: record.location.workspaceId, folder: record.launchDirectory }]
      : []
  })
  return [...tabs, ...launched]
}

/** Whether a chat or terminal filed under another workspace works in this one's folder. */
export function forkHoldsMovedAgent(
  worktreeId: string,
  filed: readonly FiledAgentFolder[]
): boolean {
  const root = splitWorktreeId(worktreeId)?.worktreePath
  return (
    root !== undefined &&
    filed.some(({ workspaceId, folder }) => {
      const below = relative(root, folder)
      const outside = below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)
      return workspaceId !== worktreeId && !outside
    })
  )
}
