// BAD-2369 (FORK.md "Removing a project names its workers in other projects"): reads them for the
// question, and stops the ones a person chose to stop.
import { randomUUID } from 'node:crypto'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '#shared/execution-host/execution-host'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type {
  ForkProjectWorkerLeft,
  ForkProjectWorkersLeft,
  ForkProjectWorkersStopped
} from '#shared/fork/project-workers-left'
import { WORKER_DOCK_UNKNOWN_MS } from '#shared/orchestration/dock/worker-dock'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { workerDockSourceOfSession } from '../../runtime/orchestration/dock/worker-dock-source'
import { stopWorkerAndHelpers } from '../../runtime/rpc/methods/orchestration/worker/worker-stop'
import { listStructuredSessionsForProject } from '../../runtime/workspaces/removal/structured-session-worktree-teardown'

type Row = {
  dispatch_id: string
  source: string | null
  worktree_id: string | null
  name: string | null
  start_name: string | null
  title: string | null
  starter_pane: string | null
  server: string | null
  remote_worktree_id: string | null
}

// A start or stop nobody saw the end of counts for an hour, as in a chat's own list of workers.
const RUNNING_WORKERS_SQL = `
  SELECT w.dispatch_id, f.source, w.worktree_id, t.display_name AS name,
         CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options, '$.name') END AS start_name,
         COALESCE(t.task_title, t.spec) AS title,
         COALESCE(d.creator_pane_key, CASE WHEN d.creator_dispatch_id IS NULL THEN r.coordinator_pane_key END) AS starter_pane,
         s.environment_name AS server, s.remote_worktree_id
    FROM worker_dispatches w
    JOIN dispatch_contexts d ON d.id = w.dispatch_id
    JOIN runs r ON r.id = d.run_id
    JOIN tasks t ON t.id = d.task_id
    LEFT JOIN worker_dock_facts f ON f.dispatch_id = w.dispatch_id
    LEFT JOIN federated_dispatches s ON s.dispatch_id = w.dispatch_id
   WHERE w.state IN ('starting', 'ready')
      OR (w.state IN ('start_unknown', 'stop_unknown') AND f.changed_at > ?)
   ORDER BY w.created_at, w.dispatch_id`

const TITLE_MAX = 80

export function forkReadProjectWorkersLeft(
  runtime: OrcaRuntimeService,
  projects: readonly { repoId: string; hostId?: string }[]
): ForkProjectWorkersLeft {
  const store = runtime.parts.host.requireStore()
  const repos = store.getRepos()
  const removed = repos.filter((repo) =>
    projects.some(
      ({ repoId, hostId }) =>
        repo.id === repoId && (hostId === undefined || getRepoExecutionHostId(repo) === hostId)
    )
  )
  if (removed.length === 0) {
    return { workers: [] }
  }
  const removedIds = new Set(removed.map(({ id }) => id))
  const chats = new Set(
    removed.flatMap((repo) =>
      listStructuredSessionsForProject(repo.id, {
        resolvedConnectionId: getRepoSshConnectionId(repo)
      }).members.map(({ sessionId }) => workerDockSourceOfSession(sessionId))
    )
  )
  const startedHere = (row: Row): boolean => {
    if (row.source) {
      return chats.has(row.source)
    }
    const workspace = row.starter_pane
      ? runtime.parts.records.getTerminalWorktreeIdForPaneKey(row.starter_pane)
      : null
    return workspace !== null && removedIds.has(getRepoIdFromWorktreeId(workspace))
  }
  const projectOf = (worktreeId: string): string | null => {
    const scope = parseWorkspaceKey(worktreeId)
    return scope?.type === 'folder'
      ? (store.getFolderWorkspace(scope.folderWorkspaceId)?.name ?? null)
      : (repos.find(({ id }) => id === getRepoIdFromWorktreeId(worktreeId))?.displayName ?? null)
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
  const rows = db.db
    .prepare(RUNNING_WORKERS_SQL)
    .all(Date.now() - WORKER_DOCK_UNKNOWN_MS) as unknown as Row[]
  return {
    workers: rows.flatMap((row): ForkProjectWorkerLeft[] => {
      const inside = row.worktree_id && removedIds.has(getRepoIdFromWorktreeId(row.worktree_id))
      if ((inside && !row.server) || !startedHere(row)) {
        return []
      }
      return [
        {
          dispatchId: row.dispatch_id,
          name: (row.name ?? row.start_name ?? row.title ?? 'Worker').slice(0, TITLE_MAX),
          project: row.server || !row.worktree_id ? null : projectOf(row.worktree_id),
          ...(row.server ? { server: row.server } : {})
        }
      ]
    })
  }
}

/** Each with the helpers under it, as `worker-stop` does. A settled one counts as stopped. */
export async function forkStopProjectWorkersLeft(
  runtime: OrcaRuntimeService,
  dispatchIds: readonly string[]
): Promise<ForkProjectWorkersStopped> {
  const unconfirmed = await mapWithConcurrency([...new Set(dispatchIds)], 4, async (dispatchId) => {
    try {
      const receipt = await stopWorkerAndHelpers(runtime, dispatchId, {
        callerFingerprint: 'fork:project-workers-left',
        requestId: randomUUID(),
        method: 'fork.projectWorkersLeft.stop',
        payloadHash: dispatchId
      })
      return receipt.state === 'stopped' || receipt.alreadySettled ? [] : [dispatchId]
    } catch {
      return [dispatchId]
    }
  })
  return { notStopped: unconfirmed.flat() }
}
