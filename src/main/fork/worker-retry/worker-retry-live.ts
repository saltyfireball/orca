// Worker retry policy (BAD-681, FORK.md): the live wiring.
// - `installForkWorkerRetry(runtime, db)`: from where the orchestration database opens; gives the
//   stop report's hook (worker-retry-stop-hook.ts) the runtime and the restart below, and arms
//   restarts a quit left waiting.
// A restart is the worker's own follow-up path: the same workspace, its saved conversation when the
// agent keeps one, and the Task's original spec.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  planWorkerFollowUp,
  startWorkerFollowUp
} from '../../runtime/rpc/methods/orchestration/messaging/worker-follow-up'
import { escalateWorkerFailure } from '../../runtime/orchestration/workers/reports/worker-failure-escalation'
import { readWorkerPresence } from '../../runtime/orchestration/db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../../runtime/orchestration/workers/reports/dispatch-report-mailbox'
import { WORKER_RETRY_HOLD_TEXT, type WorkerRetryHold } from '../../../shared/fork/worker-retry'
import { readRetryOf, settleRetry } from './retry-store'
import { resolveRetryCoordinator } from './retry-coordinator'
import { forkWorkerRetryRuntime, setForkWorkerRetryLive } from './worker-retry-stop-hook'

export function installForkWorkerRetry(runtime: OrcaRuntimeService, db: OrchestrationDb): void {
  setForkWorkerRetryLive(runtime, db, runRetry)
}

const NOT_RETRIED: Record<WorkerRetryHold | 'steered', string> = {
  ...WORKER_RETRY_HOLD_TEXT,
  steered: 'the worker was already started again'
}

/** The coordinator hears when a retry did not happen, as a normal escalation that needs it. */
function escalateFailedRetry(db: OrchestrationDb, dispatchId: string, why: string): void {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const runtime = forkWorkerRetryRuntime(db)
  if (!dispatch || !runtime) {
    return
  }
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id: `msg_retry_failed_${dispatchId}`,
      from: `dispatch:${dispatchId}`,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) => ({
        subject: 'Automatic retry did not start',
        body: `Orca could not restart the worker of ${task}: ${why}. Retry it yourself or tell the user (see the recovery reference).`
      }),
      payload: { taskId: dispatch.task_id, dispatchId, retryFailed: why }
    },
    (handle, type) => runtime.parts.mail.notifyMessageArrived(handle, type)
  )
}

async function runRetry(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): Promise<void> {
  try {
    const entry = readRetryOf(db, dispatchId)
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    if (!entry || entry.status !== 'scheduled' || !dispatch) {
      return
    }
    const task = db.tasks.getTask(dispatch.task_id, dispatch.run_id)
    if (task?.status === 'completed' || task?.status === 'failed') {
      settleRetry(db, dispatchId, 'cancelled', {
        detail: NOT_RETRIED['task-settled']
      })
      return
    }
    // A chat worker that hit a provider error or lost its provider leaves its Dispatch open (mail
    // starts it again), and no follow-up plan exists for an open Dispatch. Settle it first, unless
    // the worker is working again, which is the restart some other path already did.
    if (dispatch.status === 'pending' || dispatch.status === 'dispatched') {
      if (readWorkerPresence(db, dispatchId)?.presence === 'working') {
        settleRetry(db, dispatchId, 'cancelled', {
          detail: NOT_RETRIED.steered
        })
        return
      }
      db.dispatchCompletion.failDispatch(dispatchId, `${entry.reason}; Orca is restarting it`, {
        workerProcessExited: true,
        workerStage: 'retry_restart'
      })
      if (db.tasks.getTask(dispatch.task_id, dispatch.run_id)?.status === 'failed') {
        settleRetry(db, dispatchId, 'cancelled', {
          detail: NOT_RETRIED['task-settled']
        })
        return
      }
    }
    const plan = planWorkerFollowUp(db, dispatchId, 'dispatch')
    if (plan?.kind === 'steer') {
      settleRetry(db, dispatchId, 'cancelled', { detail: NOT_RETRIED.steered })
      return
    }
    const coordinator = await resolveRetryCoordinator(
      runtime,
      db,
      db.runs.getRun?.(dispatch.run_id)
    )
    if (plan?.kind !== 'start' || 'refused' in coordinator) {
      const why =
        plan?.kind !== 'start'
          ? WORKER_RETRY_HOLD_TEXT['cannot-resume']
          : (coordinator as { refused: string }).refused
      settleRetry(db, dispatchId, 'failed', { detail: why })
      escalateFailedRetry(db, dispatchId, why)
      return
    }
    const spec = typeof task?.spec === 'string' ? task.spec : ''
    const outcome = await startWorkerFollowUp({
      ctx: {
        runtime,
        ...(coordinator.caller ? { orchestrationCaller: coordinator.caller } : {})
      },
      db,
      plan,
      from: coordinator.from,
      message: {
        subject: `Automatic retry ${entry.attempt} after a failure`,
        body: retryBrief(entry.attempt, entry.reason, spec)
      }
    })
    if (outcome.kind === 'steer') {
      settleRetry(db, dispatchId, 'cancelled', { detail: NOT_RETRIED.steered })
      return
    }
    const started = outcome.receipt.dispatchId
    settleRetry(db, dispatchId, 'started', {
      retryDispatchId: typeof started === 'string' ? started : null
    })
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    try {
      settleRetry(db, dispatchId, 'failed', { detail: why })
      escalateFailedRetry(db, dispatchId, why)
    } catch (inner) {
      console.warn('[orchestration] worker retry failed twice', dispatchId, inner)
    }
  }
}

/** What the restarted worker is told: why, and the Task it was given, unchanged. */
export function retryBrief(attempt: number, reason: string, spec: string): string {
  const lines = [
    `Orca restarted you automatically (retry ${attempt}) because your previous attempt ended: ${reason}.`,
    'Check what is already done in this workspace, then continue the Task below and report as you were told to.'
  ]
  if (spec) {
    lines.push('', 'The Task as it was first given:', '', spec)
  }
  return lines.join('\n')
}
