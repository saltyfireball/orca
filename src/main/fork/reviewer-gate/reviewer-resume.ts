// Reviewer gate (BAD-1530, FORK.md): a review Orca closed during. The worker's done was held with
// review_pending and it waits for a result message, which a quit would otherwise never send. As the
// database opens, the Tasks whose worker was never told are read; a moment later each worker still
// waiting gets its review again on the same head, through the ordinary gate (which escalates once
// the head has used its error runs, so a host that keeps closing cannot loop), or the letter it was
// owed. Every path ends in a message to the worker. Under Pause all (BAD-1687) no review is run
// again: the Task waits, and resume-all resumes it once (a restart while paused reads it again).
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getActiveDispatchForTask } from '../../runtime/orchestration/db/dispatch-context/task-dispatch-reconciliation'
import { potentiallyLiveRemoteAttachmentSql } from '../../runtime/orchestration/db/federation/remote-attachment-liveness'
import type { RemoteDispatchAttachmentRow } from '../../runtime/orchestration/db/orchestration-records'
import { reviewErrorLetter, type ReviewRunRecord } from '../../../shared/fork/reviewer-gate'
import { liveGateWorkspace } from '../completion-contract/completion-gate-live'
import {
  subjectOfDispatch,
  subjectOfRemoteAttachment,
  type GateSubject
} from '../completion-contract/gate-subject'
import { forkReviewerGateSettings, liveReviewDeps } from './reviewer-gate-live'
import { forkPauseAllHoldsWorkerWake } from '../pause-all/pause-all-worker-wakes'
import { runReviewGate, type ReviewGateDeps, type ReviewGateOutcome } from './reviewer-gate'
import { letterFor, tellWorker } from './reviewer-run'
import {
  latestRunOfTask,
  listUntoldReviews,
  readReviewGate,
  readReviewWorkerTold,
  REVIEW_CLOSED_OUTPUT
} from './reviewer-store'

/** Long enough for the app's workspaces and chats to come back before a review is run again. */
export const REVIEW_RESUME_DELAY_MS = 10_000

let installed: { timer: ReturnType<typeof setTimeout>; done: () => void } | null = null

/** The worker still waiting on this Task here, or null when none is (it settled or was stopped). */
function waitingSubject(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  taskId: string
): GateSubject | null {
  const dispatch = getActiveDispatchForTask(db, taskId)
  if (dispatch) {
    return subjectOfDispatch(db, dispatch.id, runtime)
  }
  const attachment = db.db
    .prepare(
      `SELECT dispatch_id, task_id, worktree_id, pane_key FROM remote_dispatch_attachments
        WHERE task_id = ? AND ${potentiallyLiveRemoteAttachmentSql()} ORDER BY rowid DESC LIMIT 1`
    )
    .get(taskId) as
    | Pick<RemoteDispatchAttachmentRow, 'dispatch_id' | 'task_id' | 'worktree_id' | 'pane_key'>
    | undefined
  return attachment ? subjectOfRemoteAttachment(attachment) : null
}

function restartedText(rest: string): string {
  return `Orca restarted while the review of your done ran, and could not start it again. ${rest}`
}

/** What the worker is told when the gate did not start a new review of its head. */
function outcomeLetter(outcome: ReviewGateOutcome, closed: ReviewRunRecord): string {
  switch (outcome.kind) {
    case 'hold':
      return outcome.text
    case 'escalate':
      return reviewErrorLetter(closed)
    case 'pass':
      return restartedText(
        `Your current commit already has a clean review (${outcome.evidence}). Report done again now and the Task settles.`
      )
    case 'skipped':
      return restartedText(`The review is not run here now (${outcome.note}). Report done again.`)
    case 'none':
      return restartedText('No review is required any more. Report done again.')
  }
}

async function resumeOne(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  untold: ReviewRunRecord
): Promise<void> {
  const latest = latestRunOfTask(db, untold.taskId)
  // Something in this life already moved on (a new done started a review, or the result was told).
  if (latest?.id !== untold.id || readReviewWorkerTold(db, untold.taskId) !== null) {
    return
  }
  const subject = waitingSubject(runtime, db, untold.taskId)
  if (!subject) {
    return
  }
  const deps: ReviewGateDeps = liveReviewDeps(runtime, db, liveGateWorkspace(runtime, db), subject)
  const request = {
    taskId: subject.taskId,
    dispatchId: subject.dispatchId,
    worktreeId: subject.worktreeId,
    outcome: 'succeeded' as const
  }
  if (untold.status !== 'error' || untold.output !== REVIEW_CLOSED_OUTPUT) {
    // The review finished but its letter was still on the way when Orca closed.
    const maxRounds =
      readReviewGate(db, untold.taskId)?.gate.maxRounds ??
      forkReviewerGateSettings(runtime).maxRounds
    await tellWorker(deps, request, letterFor(untold, maxRounds))
    return
  }
  if (
    forkPauseAllHoldsWorkerWake(`review-resume:${untold.taskId}`, () => {
      void resumeOne(runtime, db, untold).catch((error: unknown) =>
        console.warn(`[reviewer-gate] the review of Task ${untold.taskId} was not resumed`, error)
      )
    })
  ) {
    console.info(`[reviewer-gate] Pause all holds the review of Task ${untold.taskId}`)
    return
  }
  const outcome = await runReviewGate(deps, request)
  if ((latestRunOfTask(db, untold.taskId)?.id ?? 0) > untold.id) {
    // A new review of the head runs; it tells the worker its result as any review does.
    return
  }
  if (outcome.kind === 'escalate') {
    try {
      await deps.escalate?.({ ...request, text: outcome.text })
    } catch {
      // The Decision inbox row still carries it.
    }
  }
  await tellWorker(deps, request, outcomeLetter(outcome, untold))
}

/** Reruns or reports every review the app closed before its worker heard the result. */
export async function resumeUntoldReviews(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  untold: readonly ReviewRunRecord[]
): Promise<void> {
  for (const run of untold) {
    try {
      await resumeOne(runtime, db, run)
    } catch (error) {
      console.warn(`[reviewer-gate] the review of Task ${run.taskId} was not resumed`, error)
    }
  }
}

/** From where the orchestration database opens. Returns the run once it has gone through every Task. */
export function installForkReviewResume(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  delayMs = REVIEW_RESUME_DELAY_MS
): Promise<void> {
  if (installed) {
    clearTimeout(installed.timer)
    installed.done()
    installed = null
  }
  let untold: ReviewRunRecord[] = []
  try {
    untold = listUntoldReviews(db)
  } catch (error) {
    console.warn('[reviewer-gate] reviews the app closed during were not read', error)
  }
  if (untold.length === 0) {
    return Promise.resolve()
  }
  return new Promise<void>((done) => {
    const timer = setTimeout(() => {
      installed = null
      void resumeUntoldReviews(runtime, db, untold).finally(done)
    }, delayMs)
    timer.unref?.()
    installed = { timer, done }
  })
}
