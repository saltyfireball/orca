// Worker retry (BAD-681) in worker-turn-stop-report.ts. That upstream file sits at max-lines, so the
// stop's structured exit is an intersected field and a scheduled retry's mail wraps upstream's own
// escalation, which it replaces with news (BAD-1640).
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import type { WorkerFailureEscalation } from '../../runtime/orchestration/workers/reports/worker-failure-escalation'
import type { WorkerTurnStop } from '../../runtime/orchestration/workers/turn-stops/worker-turn-stop-report'
import type { WorkerExitKind } from '../../../shared/fork/worker-retry'
import { forkWorkerRetryOnStop } from './worker-retry-stop-hook'

export type ForkWorkerTurnStopFields = {
  /** How it went away, structured (BAD-765): the worker retry decides on this, never on `cause`. */
  exitKind?: WorkerExitKind
}

/** Upstream's escalation, or, when the policy scheduled a retry, news of it, not a request to act. */
export function forkRetryMail(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'id' | 'run_id' | 'task_id'>,
  stop: WorkerTurnStop,
  mail: WorkerFailureEscalation
): WorkerFailureEscalation {
  const retry = forkWorkerRetryOnStop(db, dispatch, {
    reason: stop.reason,
    cause: stop.cause,
    exitKind: stop.exitKind,
    requestErrorKind: stop.requestError?.kind,
    neverStarted: stop.neverStarted,
    settled: stop.settled
  })
  if (!retry) {
    return mail
  }
  return {
    ...mail,
    notice: true,
    describe: (task) => ({ subject: retry.subject, body: retry.body(task) }),
    payload: { ...mail.payload, retrying: true }
  }
}
