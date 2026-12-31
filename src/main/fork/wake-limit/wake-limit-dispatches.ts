// BAD-2326: the wake limit of a chat that works on a Dispatch, and what its coordinator is told.
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { dispatchReportMailbox } from '../../runtime/orchestration/workers/reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../../runtime/orchestration/workers/reports/worker-failure-escalation'

/** The Dispatches this chat still works on. */
export function liveDispatchesOf(db: OrchestrationDb | null, sessionId: string): { id: string }[] {
  if (!db || db.isClosed || !isOrcaSessionId(sessionId)) {
    return []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT of one TEXT primary key.
  return db.db
    .prepare(
      `SELECT id FROM dispatch_contexts
        WHERE assignee_orca_session_id = ? AND status IN ('pending', 'dispatched')`
    )
    .all(canonicalOrcaSessionId(sessionId)) as { id: string }[]
}

/** One escalation per hold, to whoever the worker reports to: which worker waits, and why. */
export function tellCoordinatorOfHeldWorker(
  db: OrchestrationDb | null,
  worker: { dispatchId: string; title: string; count: number; heldAt: number },
  notify: (mailbox: string, type: string) => void
): void {
  const { dispatchId, title, count, heldAt } = worker
  const dispatch = db && !db.isClosed && db.dispatches.getDispatchContextById(dispatchId)
  if (!db || !dispatch) {
    return
  }
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id: `msg_wake_limit_${dispatchId}_${heldAt}`,
      from: `dispatch:${dispatchId}`,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => ({
        subject: 'Mail to a worker is held at the wake limit',
        body: `The worker of ${task}, chat "${title}", was started ${count} times in a row by mail from other agents with no message from a person. Further mail from other agents to it is kept unread, not dropped, and goes on once a person writes in that chat or chooses Continue in the Decision inbox. If it waits for an answer from another worker, send it that answer yourself: your own mail still reaches it, and its reports still reach you.`
      }),
      payload: { taskId: dispatch.task_id, dispatchId, wakeLimit: count }
    },
    notify
  )
}
