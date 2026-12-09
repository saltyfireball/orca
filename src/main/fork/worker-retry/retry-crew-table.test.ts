// BAD-1645: the retry a worker's row shows is read from memory. retry-store.ts writes the table and
// notes each write here in the same call; a start loads the rows from the file through the fork
// tables worker, so a restart shows the same retries, and a settle made before that load landed
// is not lost.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { resetForkTablesForTests } from '../fork-tables/fork-tables-client'
import { forkCrewRetryOf } from './retry-crew'
import { retryCrewRows } from './retry-crew-table'
import { recordRetry, recordSkippedRetry, settleRetry } from './retry-store'

let dir = ''
let db: OrchestrationDb
let tables: ForkTablesTestHost

const entry = (dispatchId: string) => ({
  taskId: `task-${dispatchId}`,
  runId: null,
  dispatchId,
  attempt: 1,
  reason: 'exited',
  dueAtMs: Date.UTC(2026, 0, 15, 12)
})

beforeEach(async () => {
  resetForkTablesForTests()
  dir = mkdtempSync(join(tmpdir(), 'retry-crew-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
  tables = await installForkTablesForTest(join(dir, 'orchestration.db'))
})

afterEach(() => {
  tables.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

it('shows each write at once, and the same retries after a restart', async () => {
  recordRetry(db, entry('d-waiting'))
  recordRetry(db, entry('d-ended'))
  settleRetry(db, 'd-ended', 'started', { retryDispatchId: 'd-restart' })
  recordSkippedRetry(db, { ...entry('d-skipped'), detail: 'not a retry' })
  const shown = () =>
    ['d-waiting', 'd-ended', 'd-restart', 'd-skipped'].map((id) => forkCrewRetryOf(db, id))
  const before = shown()
  expect(before).toEqual([
    {
      attempt: 1,
      reason: 'exited',
      side: 'ended',
      state: 'waiting',
      dueAt: '2026-01-15T12:00:00.000Z'
    },
    { attempt: 1, reason: 'exited', side: 'ended', state: 'restarted' },
    { attempt: 1, reason: 'exited', side: 'restart', state: 'restarted' },
    undefined
  ])
  await tables.restart()
  expect(shown()).toEqual(before)
})

it('keeps a settle made before the load landed', () => {
  retryCrewRows.reset()
  settleRetry(db, 'd-early', 'failed', { detail: 'gave up' })
  retryCrewRows.load([
    {
      dispatch_id: 'd-early',
      retry_dispatch_id: null,
      attempt: 2,
      reason: 'exited',
      status: 'scheduled',
      due_at: '2026-01-15T12:00:00.000Z',
      detail: null
    }
  ])
  expect(forkCrewRetryOf(db, 'd-early')).toEqual({
    attempt: 2,
    reason: 'exited',
    side: 'ended',
    state: 'gave-up',
    detail: 'gave up'
  })
})
