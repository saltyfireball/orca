// Worker archive (FORK.md, BAD-1055): a finished worker's own chat goes on after its report (a
// monitor expiring, Orca's own mail) and stamps the workspace's activity, which read as "used after
// the worker finished". A workspace whose only open agents are the workers' own chats, all idle, and
// that has no other terminal is not used by anyone else, so its activity stamp is not held against it.
import type { WorkerWorkspaceRecord } from './worker-archive-query'

const CHAT_PANE = 'structured-agent-session-'

/** The chat session a structured pane belongs to, whatever tab shows it now; null for a terminal pane. */
export function chatSessionOfPane(paneKey: string | null | undefined): string | null {
  if (!paneKey?.startsWith(CHAT_PANE)) {
    return null
  }
  const end = paneKey.indexOf(':')
  return paneKey.slice(CHAT_PANE.length, end === -1 ? undefined : end) || null
}

/** The part of a `worktree ps` row this reads. */
export type OwnSessionPsRow = {
  worktreeId: string
  liveTerminalCount?: number
  agents: readonly { orcaSessionId?: string; paneKey?: string; state?: string }[]
}

/** Workspaces where every open agent is a worker's own idle chat and no other terminal is open. */
export function workspacesWithOnlyOwnIdleChats(
  rows: readonly OwnSessionPsRow[],
  records: readonly WorkerWorkspaceRecord[],
  sessionOfHandle: (handle: string) => string | null
): Set<string> {
  const found = new Set<string>()
  for (const record of records) {
    const row = rows.find((entry) => entry.worktreeId === record.worktreeId)
    if (!row || row.agents.length === 0 || (row.liveTerminalCount ?? 1) !== 0) {
      continue
    }
    const own = new Set(
      record.dispatches.flatMap((dispatch) => {
        const session =
          chatSessionOfPane(dispatch.paneKey) ??
          (dispatch.terminalHandle ? sessionOfHandle(dispatch.terminalHandle) : null)
        return session ? [session] : []
      })
    )
    const allOwnIdle = row.agents.every((agent) => {
      const session = agent.orcaSessionId ?? chatSessionOfPane(agent.paneKey)
      return agent.state === 'done' && session !== undefined && session !== null && own.has(session)
    })
    if (allOwnIdle) {
      found.add(record.worktreeId)
    }
  }
  return found
}
