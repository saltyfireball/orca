// BAD-1394 (BAD-681's retry line): the worker island above a chat's composer carries each of its
// workers' automatic retries. A real orchestration database, the island's live stream for the chat
// and the retry store the retry policy writes through: each change to a retry is published to the
// open island, on the worker that ended and on the worker a restart started.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { subscribeWorkerDock } from '../../runtime/orchestration/dock/worker-dock-stream'
import { readWorkerDock } from '../../runtime/orchestration/dock/worker-dock-read'
import { observeWorker } from '../../runtime/orchestration/workers/turn-stops/worker-presence-report'
import type { WorkerDockSnapshot } from '../../../shared/orchestration/dock/worker-dock'
import { WORKER_RETRY_HOLD_TEXT } from '../../../shared/fork/worker-retry'
import { recordRetry, recordSkippedRetry, settleRetry } from './retry-store'

const SESSION = '22222222-2222-4222-8222-222222222222'
const PARTY = `orca_session_id:${SESSION}`
const REASON = 'the worker process exited'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

function worker(spec: string): { dispatchId: string; taskId: string } {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: SESSION as never },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'claude' }
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return { dispatchId: dispatch.id, taskId: task.id }
}

/** The worker's process exited: the stop report the retry policy reads, which fails its Dispatch. */
function ended(dispatchId: string): void {
  observeWorker(
    db,
    { kind: 'local', dispatch: db.dispatches.getDispatchContextById(dispatchId)! },
    {
      presence: 'gone',
      fence: `pid-${dispatchId}`,
      legacyStopKey: `exit:pid-${dispatchId}`,
      gone: {
        from: 'term_worker',
        reason: 'exited',
        lastOutput: undefined,
        exitKind: 'process_exited'
      }
    },
    { getDb: () => db, isWaitingForMail: () => false, notify: vi.fn() }
  )
}

async function settled(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
  }
  await vi.dynamicImportSettled()
}

describe('the retry line of a worker on the worker island', () => {
  it('publishes each change to a retry on the workers it concerns', async () => {
    const first = worker('Port the importer')
    ended(first.dispatchId)
    const seen: WorkerDockSnapshot[] = []
    const stop = subscribeWorkerDock(db, PARTY, (value) => seen.push(value), undefined, true, true)
    try {
      const retryOf = async (dispatchId: string) => {
        await settled()
        await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))
        return seen.at(-1)!.rows.find((row) => row.dispatchId === dispatchId)?.forkRetry
      }
      expect(await retryOf(first.dispatchId)).toBeUndefined()

      const dueAtMs = Date.parse('2026-11-23T14:05:00Z')
      recordRetry(db, {
        taskId: first.taskId,
        runId: null,
        dispatchId: first.dispatchId,
        attempt: 1,
        reason: REASON,
        dueAtMs
      })
      await vi.waitFor(async () =>
        expect(await retryOf(first.dispatchId)).toEqual({
          attempt: 1,
          reason: REASON,
          state: 'waiting',
          side: 'ended',
          dueAt: new Date(dueAtMs).toISOString()
        })
      )

      const restart = worker('Port the importer (retry 1)')
      settleRetry(db, first.dispatchId, 'started', { retryDispatchId: restart.dispatchId })
      await vi.waitFor(async () =>
        expect(await retryOf(first.dispatchId)).toMatchObject({
          state: 'restarted',
          side: 'ended'
        })
      )
      expect(await retryOf(restart.dispatchId)).toEqual({
        attempt: 1,
        reason: REASON,
        state: 'restarted',
        side: 'restart'
      })

      // The restart ended too, and the policy's limit left it to the coordinator.
      ended(restart.dispatchId)
      recordSkippedRetry(db, {
        taskId: restart.taskId,
        runId: null,
        dispatchId: restart.dispatchId,
        attempt: 2,
        reason: REASON,
        detail: WORKER_RETRY_HOLD_TEXT.exhausted
      })
      await vi.waitFor(async () =>
        expect(await retryOf(restart.dispatchId)).toEqual({
          attempt: 2,
          reason: REASON,
          state: 'gave-up',
          side: 'ended',
          detail: WORKER_RETRY_HOLD_TEXT.exhausted
        })
      )
    } finally {
      stop()
    }
  })

  it('reads no retry for a worker that has none, and none for a skip that was never a retry', () => {
    const plain = worker('Write the notes')
    const closed = worker('Tidy the folder')
    ended(closed.dispatchId)
    recordSkippedRetry(db, {
      taskId: closed.taskId,
      runId: null,
      dispatchId: closed.dispatchId,
      attempt: 1,
      reason: REASON,
      detail: 'it was closed on purpose'
    })
    const rows = readWorkerDock(db, { party: PARTY, direction: 'around', currentOnly: true }).rows
    expect(rows.map((row) => row.dispatchId).sort()).toEqual(
      [plain.dispatchId, closed.dispatchId].sort()
    )
    expect(rows.every((row) => row.forkRetry === undefined)).toBe(true)
  })
})
