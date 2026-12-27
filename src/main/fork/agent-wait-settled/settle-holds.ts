// Fork (BAD-1828, FORK.md "orca agent wait --until settled"): what still holds a coordinator chat
// from being settled, read from its own journal and from the Runs it coordinates.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { ForkLostWorker, ForkSettleHold } from '../../../shared/fork/agent-wait-settled'

export type SettleChatHost = Pick<StructuredAgentSessionHost, 'currentWork' | 'history'>

export type ChatSettleRead = {
  holds: ForkSettleHold[]
  question: { id: string; kind: 'question' | 'permission' } | null
}

/** The chat's running turn, its queued messages, its background tasks and what it asks a person. */
export async function readChatSettleHolds(
  host: SettleChatHost,
  sessionId: string
): Promise<ChatSettleRead> {
  const work = await host.currentWork(sessionId)
  const prompt = work?.actionablePrompts()[0]
  const holds: ForkSettleHold[] = work?.working() ? [{ kind: 'turn_running' }] : []
  const history = await host.history({ sessionId, direction: 'tail', limit: 1 })
  if (history.ok) {
    const { page } = history
    const queued = (page.queuedMessages ?? []).filter(
      (card) => card.state === 'waiting' && !card.paused
    ).length
    if (queued > 0 && !page.queuePause) {
      holds.push({ kind: 'queued_messages', count: queued })
    }
    const tasks = page.backgroundTasks?.children?.length ?? 0
    if (tasks > 0) {
      holds.push({ kind: 'background_tasks', count: tasks })
    }
  }
  return {
    holds,
    question: prompt
      ? { id: prompt.itemId, kind: prompt.body.kind === 'approval' ? 'permission' : 'question' }
      : null
  }
}

type TaskRead = {
  id: string
  task_title: string | null
  display_name: string | null
  status: string
  result: string | null
  created_at: string
}

type AttemptRead = { id: string; status: string; last_failure: string | null; created_at: string }

const LOCAL_ATTEMPT_SQL = `SELECT id, status, last_failure, created_at FROM dispatch_contexts
  WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
const REMOTE_ATTEMPT_SQL = `SELECT dispatch_id AS id, status, last_failure, created_at
  FROM remote_dispatches WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
const REMOTE_STARTING_SQL = `SELECT 1 FROM remote_placements WHERE task_id = ? AND state = 'reserved'`

function latestAttempt(db: OrchestrationDb, taskId: string): AttemptRead | null {
  const local = db.db.prepare(LOCAL_ATTEMPT_SQL).get(taskId) as AttemptRead | undefined
  let remote: AttemptRead | undefined
  try {
    remote = db.db.prepare(REMOTE_ATTEMPT_SQL).get(taskId) as AttemptRead | undefined
  } catch {
    // A database without the paired-server tables has no remote attempt.
  }
  if (!local || !remote) {
    return local ?? remote ?? null
  }
  return remote.created_at > local.created_at ? remote : local
}

function remoteStarting(db: OrchestrationDb, taskId: string): boolean {
  try {
    return db.db.prepare(REMOTE_STARTING_SQL).get(taskId) !== undefined
  } catch {
    return false
  }
}

export type RunSettleRead = { holds: ForkSettleHold[]; lost: ForkLostWorker[] }

/** The workers of every Run this chat coordinates, here or on a paired server, and the mail that
 *  would wake it. `since` (SQLite time) keeps an older Task's lost worker from ending this wait. */
export function readRunSettleHolds(
  db: OrchestrationDb,
  orcaSessionId: string,
  since: string
): RunSettleRead {
  if (!isOrcaSessionId(orcaSessionId)) {
    return { holds: [], lost: [] }
  }
  const coordinator = { orcaSessionId, paneKey: null, terminalHandle: null }
  const runs = db.runs.runsBoundToCoordinator(coordinator)
  const holds: ForkSettleHold[] = []
  const lost: ForkLostWorker[] = []
  const mailboxes = [formatOrcaSessionAddress(orcaSessionId), ...runs.map((run) => `run:${run.id}`)]
  for (const mailbox of mailboxes) {
    if (db.inbox.hasUnreadMessages(mailbox)) {
      holds.push({ kind: 'unread_mail', mailbox })
    }
  }
  for (const run of runs) {
    const tasks = db.db
      .prepare(
        `SELECT id, task_title, display_name, status, result, created_at FROM tasks
         WHERE run_id = ? AND (status IN ('dispatched', 'ready', 'failed', 'blocked'))`
      )
      .all(run.id) as TaskRead[]
    for (const task of tasks) {
      const title = task.display_name ?? task.task_title
      const attempt = latestAttempt(db, task.id)
      if (task.status === 'dispatched') {
        holds.push({
          kind: 'worker_running',
          taskId: task.id,
          title,
          dispatchId: attempt?.id ?? null
        })
        continue
      }
      if (remoteStarting(db, task.id)) {
        holds.push({ kind: 'worker_starting', taskId: task.id, title })
        continue
      }
      if (task.created_at < since) {
        continue
      }
      if (task.status === 'blocked') {
        holds.push({ kind: 'task_blocked', taskId: task.id, title })
        continue
      }
      // A report settles the Task with its result; a worker that ended without one leaves the
      // Task ready for a retry (or failed past the retry limit) with no result.
      const reported = task.status === 'failed' && task.result !== null
      if (
        !reported &&
        attempt &&
        (attempt.status === 'failed' || attempt.status === 'circuit_broken')
      ) {
        lost.push({ taskId: task.id, title, dispatchId: attempt.id, failure: attempt.last_failure })
      }
    }
  }
  return { holds, lost }
}
