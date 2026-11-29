// Worker archive (FORK.md, BAD-1031): the workers this machine started on paired servers
// (`worker-start --on`), with the workspace each made there. Only this machine knows which bot
// started them: the server sees a dispatch from another machine and no bot. Reads only.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

export type RemoteWorkerWorkspace = {
  dispatchId: string
  environmentId: string
  environmentName: string
  /** The workspace id on the server. */
  worktreeId: string
  /** The worker's agent on the server, as `worktree ps` there names it. */
  terminalHandle: string | null
  /** The dispatch state as this machine last saw it. */
  state: string | null
  creatorSessionId: string | null
  creatorPaneKey: string | null
}

type Row = {
  dispatch_id: string
  environment_id: string
  environment_name: string
  remote_worktree_id: string
  remote_terminal_handle: string | null
  state: string | null
  creator_session: string | null
  creator_pane: string | null
}

export function listRemoteWorkerWorkspaces(db: OrchestrationDb): RemoteWorkerWorkspace[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT f.dispatch_id, f.environment_id, f.environment_name, f.remote_worktree_id,
              f.remote_terminal_handle, w.state,
              c.creator_orca_session_id AS creator_session, c.creator_pane_key AS creator_pane
         FROM federated_dispatches f
         LEFT JOIN worker_dispatches w ON w.dispatch_id = f.dispatch_id
         LEFT JOIN dispatch_contexts c ON c.id = f.dispatch_id
        WHERE f.remote_worktree_id IS NOT NULL
       UNION ALL
       SELECT r.dispatch_id, r.environment_id, COALESCE(l.server_name, r.environment_id),
              r.worktree_id, NULL, r.worker_state, r.creator_orca_session_id, r.creator_pane_key
         FROM remote_dispatches r
         LEFT JOIN remote_run_links l ON l.conversation_id = r.conversation_id
        WHERE r.worktree_id IS NOT NULL`
    )
    .all() as Row[]
  return rows.map((row) => ({
    dispatchId: row.dispatch_id,
    environmentId: row.environment_id,
    environmentName: row.environment_name,
    worktreeId: row.remote_worktree_id,
    terminalHandle: row.remote_terminal_handle,
    state: row.state,
    creatorSessionId: row.creator_session,
    creatorPaneKey: row.creator_pane
  }))
}

/** Per server id, the workspaces there that workers of `bot` (its name or id) made. */
export function remoteWorktreesOfBot(
  workspaces: readonly RemoteWorkerWorkspace[],
  botOf: (workspace: RemoteWorkerWorkspace) => { id: string; name: string } | null,
  bot: string
): Map<string, string[]> {
  const needle = bot.trim().toLowerCase()
  const byServer = new Map<string, string[]>()
  for (const workspace of workspaces) {
    const owner = botOf(workspace)
    if (owner && (owner.id.toLowerCase() === needle || owner.name.toLowerCase() === needle)) {
      const ids = byServer.get(workspace.environmentId) ?? []
      if (!ids.includes(workspace.worktreeId)) {
        ids.push(workspace.worktreeId)
      }
      byServer.set(workspace.environmentId, ids)
    }
  }
  return byServer
}
