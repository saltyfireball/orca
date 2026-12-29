// Worker retry policy (BAD-681, FORK.md): the one hook upstream's stop report calls.
// - `forkWorkerRetryOnStop(db, dispatch, stop)`: from the stop report of a local worker, before it
//   is mailed. When the policy says to retry, the restart is recorded and scheduled, and the
//   coordinator gets a notice that says so instead of a demand to act. Otherwise it returns
//   undefined and the report goes out as before.
// The restart itself runs in worker-retry-live.ts, handed in at install: it reaches the worker
// start code, which reaches the stop report, so importing it here would be a cycle (BAD-1642).
import { isForkPauseAllEngaged } from '../pause-all/pause-all-state'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import {
  decideWorkerRetry,
  resolveWorkerRetryPolicy,
  workerRetryReason,
  WORKER_RETRY_HOLD_TEXT,
  type WorkerRetryHold,
  type WorkerRetryStop
} from '../../../shared/fork/worker-retry'
import {
  countRetryChain,
  listScheduled,
  readRetryOf,
  readRunPolicy,
  recordRetry,
  recordSkippedRetry
} from './retry-store'
import { restartBlocker } from './retry-coordinator'

/** Starts a due restart; worker-retry-live.ts hands it in, as it reaches the worker start code. */
export type ForkWorkerRetryRun = (
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
) => Promise<void>

type Live = { runtime: OrcaRuntimeService; db: OrchestrationDb; run: ForkWorkerRetryRun }

let live: Live | null = null
/** A restart that came due while pause-all is engaged looks again this often. */
const PAUSED_RECHECK_MS = 30_000
const timers = new Map<string, ReturnType<typeof setTimeout>>()

export function setForkWorkerRetryLive(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  run: ForkWorkerRetryRun
): void {
  for (const timer of timers.values()) {
    clearTimeout(timer)
  }
  timers.clear()
  live = { runtime, db, run }
  // After the open returns, so a restart can use the database it is opening.
  setTimeout(() => {
    if (live?.db !== db) {
      return
    }
    try {
      for (const entry of listScheduled(db)) {
        arm(db, entry.dispatchId, entry.dueAtMs)
      }
    } catch (error) {
      console.warn('[orchestration] worker retries were not re-armed', error)
    }
  }, 0).unref?.()
}

/** The runtime the hook was installed with for this database; null for any other. */
export function forkWorkerRetryRuntime(db: OrchestrationDb): OrcaRuntimeService | null {
  return live && live.db === db ? live.runtime : null
}

export type ForkWorkerRetryNotice = {
  subject: string
  body: (task: string) => string
}

/** True when a worker sent its own worker_done for this Dispatch and the lifecycle took it. */
function workerSentDone(db: OrchestrationDb, dispatchId: string): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 FROM messages
        WHERE type = 'worker_done' AND json_valid(payload)
          AND json_extract(payload, '$.dispatchId') = ?
          AND json_type(payload, '$._orcaLifecycleRejection.code') IS NOT 'text'
        LIMIT 1`
    )
    .get(dispatchId)
  return row !== undefined
}

function formatDelay(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} seconds`
}

export function forkWorkerRetryOnStop(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'id' | 'run_id' | 'task_id'>,
  stop: WorkerRetryStop
): ForkWorkerRetryNotice | undefined {
  if (!live || live.db !== db) {
    return undefined
  }
  try {
    const settings = live.runtime.parts.host.requireStore().getSettings() as never
    const policy = resolveWorkerRetryPolicy(settings, readRunPolicy(db, dispatch.run_id))
    const earlier = readRetryOf(db, dispatch.id)
    const noticeOf = (attempt: number, delayMs: number, reason: string): ForkWorkerRetryNotice => ({
      subject: 'Worker ended; Orca is retrying it',
      body: (task) =>
        `The worker of ${task} ended: ${reason}. Orca will restart it in the same workspace in about ${formatDelay(delayMs)} (automatic retry ${attempt} of ${policy.max}). Do not start it again yourself; you hear again if the retry fails or the limit is reached. \`orca retry show --task ${dispatch.task_id}\` lists the retries.`
    })
    if (earlier?.status === 'skipped') {
      // The same stop reported again: already decided, and it stays with the coordinator.
      return undefined
    }
    if (earlier && earlier.status !== 'cancelled') {
      // The same stop reported again: it is the same retry.
      return noticeOf(
        earlier.attempt,
        Math.max(0, Date.parse(earlier.dueAt) - Date.now()),
        earlier.reason
      )
    }
    const attemptsUsed = countRetryChain(db, dispatch.id)
    const decision = decideWorkerRetry({
      policy,
      stop,
      attemptsUsed,
      blocked: restartBlocker(db, dispatch.run_id, dispatch.id),
      workerReported: workerSentDone(db, dispatch.id),
      taskStatus: db.tasks.getTask(dispatch.task_id, dispatch.run_id)?.status ?? null
    })
    if (!decision.retry) {
      // `orca retry show` says why a failure was left to the coordinator. Stops that are no failure
      // and a policy that is off are not worth a row.
      if (policy.enabled && WORKER_RETRY_SKIP_RECORDED.has(decision.why)) {
        recordSkippedRetry(db, {
          taskId: dispatch.task_id,
          runId: dispatch.run_id,
          dispatchId: dispatch.id,
          attempt: attemptsUsed,
          reason: workerRetryReason(stop),
          detail: WORKER_RETRY_HOLD_TEXT[decision.why]
        })
      }
      return undefined
    }
    const dueAtMs = Date.now() + decision.delayMs
    if (
      !recordRetry(db, {
        taskId: dispatch.task_id,
        runId: dispatch.run_id,
        dispatchId: dispatch.id,
        attempt: decision.attempt,
        reason: decision.reason,
        dueAtMs
      })
    ) {
      return undefined
    }
    arm(db, dispatch.id, dueAtMs)
    return noticeOf(decision.attempt, decision.delayMs, decision.reason)
  } catch (error) {
    // A failure here must never hide the report: it goes to the coordinator as it always did.
    console.warn('[orchestration] worker retry decision failed', dispatch.id, error)
    return undefined
  }
}

function arm(db: OrchestrationDb, dispatchId: string, dueAtMs: number): void {
  const existing = timers.get(dispatchId)
  if (existing) {
    clearTimeout(existing)
  }
  const timer = setTimeout(
    () => {
      timers.delete(dispatchId)
      // Pause all (BAD-685, FORK.md): a due restart waits while paused and stays scheduled.
      if (isForkPauseAllEngaged()) {
        arm(db, dispatchId, Date.now() + PAUSED_RECHECK_MS)
        return
      }
      if (live?.db === db) {
        void live.run(live.runtime, db, dispatchId)
      }
    },
    Math.min(Math.max(0, dueAtMs - Date.now()), 2 ** 31 - 1)
  )
  timer.unref?.()
  timers.set(dispatchId, timer)
}

/** Holds worth a row in `orca retry show`: a failure the policy left to the coordinator. */
const WORKER_RETRY_SKIP_RECORDED: ReadonlySet<WorkerRetryHold> = new Set([
  'deliberate',
  'may-still-run',
  'never-started',
  'not-transient',
  'exhausted',
  'worker-reported',
  'cannot-resume',
  'no-coordinator'
])
