// BAD-1691: a worker start on a server already running two fresh workers failed at worktree_create
// with "database is locked" while the fork tables worker's own connection wrote to the
// orchestration database. These run the real database file, the real stage writes and a real
// second thread that holds the write lock as that worker's write does.
import { withFlatParts } from '../flat-runtime.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/dispatch-row-writer'
import { createWorkerWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import {
  installForkTablesForTest,
  type ForkTablesTestHost
} from '../fork-tables/fork-tables.test-fixture'
import { forkRecordCoordinatorChat } from '../service-reply/worker-coordinator'
import {
  BUSY_WORKER_START_RETRY_DELAYS_MS,
  forkRetryWorkerStartWhileBusy
} from './busy-worker-start'

// The other connection: opened as the fork tables worker opens its own, it takes the write lock,
// says so, keeps it for `holdMs`, then commits.
const HOLDER_SOURCE = `
const { DatabaseSync } = require('node:sqlite');
const { workerData } = require('node:worker_threads');
const db = new DatabaseSync(workerData.path, { timeout: 5000 });
db.exec('CREATE TABLE IF NOT EXISTS fork_test_rows (id TEXT)');
db.exec('BEGIN IMMEDIATE');
db.prepare("INSERT INTO fork_test_rows VALUES ('row')").run();
Atomics.store(workerData.held, 0, 1);
Atomics.notify(workerData.held, 0);
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.holdMs);
db.exec('COMMIT');
db.close();
`

/** Starts the other connection's write and returns once it holds the lock; resolves on its exit. */
function holdWriteLock(path: string, holdMs: number): { released: Promise<void> } {
  const held = new Int32Array(new SharedArrayBuffer(4))
  const worker = new Worker(HOLDER_SOURCE, { eval: true, workerData: { path, held, holdMs } })
  const released = new Promise<void>((resolve, reject) => {
    worker.once('error', reject)
    worker.once('exit', () => resolve())
  })
  // ast-grep-ignore: the other thread takes the lock; this waits on it, not on the clock.
  Atomics.wait(held, 0, 0, 5_000)
  if (Atomics.load(held, 0) !== 1) {
    throw new Error('the other connection never took the write lock')
  }
  return { released }
}

let dir: string | undefined
let db: OrchestrationDb | undefined
let forkTables: ForkTablesTestHost | undefined

afterEach(() => {
  forkTables?.close()
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
  forkTables = db = dir = undefined
})

function openServer(): { path: string; db: OrchestrationDb; startDispatch: () => string } {
  dir = mkdtempSync(join(tmpdir(), 'orchestration-write-lock-'))
  const path = join(dir, 'orchestration.db')
  const opened = new OrchestrationDb(path)
  db = opened
  const runId = opened.runs.createRun({
    objective: 'work',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  }).id
  const startDispatch = () => {
    const task = opened.tasks.createTask({ runId, spec: 'work' })
    return opened.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    }).dispatch.id
  }
  return { path, db: opened, startDispatch }
}

/** The worker start's worktree step, on the real database with a runtime that makes no files. */
function createWorktreeFor(server: OrchestrationDb, dispatchId: string, n: number) {
  return createWorkerWorktree({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation calls only the methods faked here.
    runtime: withFlatParts({
      showRepo: async () => ({ id: 'repo-sandbox', kind: 'git' }),
      createManagedWorktree: async () => ({
        worktree: { id: `repo-sandbox::/worker-${n}`, repoId: 'repo-sandbox' },
        startupTerminal: { spawned: true, handle: `term_worker_${n}` }
      }),
      listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false })
    }) as never,
    db: server,
    dispatchId,
    requestedWorktree: 'new-top-level',
    target: { repoSelector: 'id:repo-sandbox' },
    params: { name: `worker-${n}`, from: 'term_coord' },
    agent: 'claude',
    terminalTitle: 'worker',
    withAgentTerminal: true,
    effects: []
  })
}

describe('orchestration writes beside the fork tables worker (BAD-1691)', () => {
  it('starts a third worker while another connection holds the write lock, by waiting for it', async () => {
    const server = openServer()
    const [first, second, third] = [
      server.startDispatch(),
      server.startDispatch(),
      server.startDispatch()
    ]
    await createWorktreeFor(server.db, first, 1)
    await createWorktreeFor(server.db, second, 2)

    const holder = holdWriteLock(server.path, 300)
    // Before the fix this failed at once: its stage write reads, then cannot take the lock.
    await expect(createWorktreeFor(server.db, third, 3)).resolves.toMatchObject({
      terminalHandle: 'term_worker_3'
    })
    await holder.released

    for (const dispatchId of [first, second, third]) {
      expect(server.db.workerDispatches.getWorkerDispatch(dispatchId)?.stage).toBe(
        'worktree_created'
      )
    }
  })

  it('names the database and the fork tables write in flight when the lock outlasts the wait', async () => {
    const server = openServer()
    forkTables = await installForkTablesForTest(server.path)
    let landWrite = () => {}
    forkTables.waitOn.set(
      'coordinatorChat.record',
      new Promise<void>((resolve) => (landWrite = resolve))
    )
    forkRecordCoordinatorChat('ctx_elsewhere', 'chat-elsewhere')
    const dispatchId = server.startDispatch()
    server.db.db.pragma('busy_timeout = 50')

    const holder = holdWriteLock(server.path, 1_000)
    let failure: unknown
    try {
      server.db.workerStages.recordWorkerStage({ dispatchId, stage: 'worktree_creating' })
    } catch (error) {
      failure = error
    }
    await holder.released
    landWrite()

    expect(String(failure)).toContain('database is locked: orchestration.db stayed locked')
    expect(String(failure)).toContain('coordinatorChat.record')
    // The failed write left no transaction open behind it.
    expect(server.db.db.isTransaction).toBe(false)
    server.db.workerStages.recordWorkerStage({ dispatchId, stage: 'worktree_creating' })
    expect(server.db.workerDispatches.getWorkerDispatch(dispatchId)?.stage).toBe(
      'worktree_creating'
    )
  })

  it('fails a start on a locked database without spending its retries', () => {
    const server = openServer()
    const dispatchId = server.startDispatch()

    server.db.workerDispatches.failWorkerStart(dispatchId, 'worktree_create', 'database is locked')

    const dispatch = server.db.dispatches.getDispatchContextById(dispatchId)
    expect(dispatch).toMatchObject({ status: 'failed', failure_count: 0 })
  })

  it('still counts a start that failed for another reason', () => {
    const server = openServer()
    const dispatchId = server.startDispatch()

    server.db.workerDispatches.failWorkerStart(
      dispatchId,
      'worktree_create',
      'git worktree add failed'
    )

    expect(server.db.dispatches.getDispatchContextById(dispatchId)?.failure_count).toBe(1)
  })
})

describe('forkRetryWorkerStartWhileBusy', () => {
  const locked = () => Object.assign(new Error('database is locked'), { errcode: 5 })

  it('tries a start again while the database is locked and nothing was made', async () => {
    const waits: number[] = []
    const place = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(locked())
      .mockRejectedValueOnce(locked())
      .mockResolvedValue('placed')

    await expect(
      forkRetryWorkerStartWhileBusy([], place, async (ms) => void waits.push(ms))
    ).resolves.toBe('placed')
    expect(waits).toEqual([...BUSY_WORKER_START_RETRY_DELAYS_MS])
  })

  it('fails with the lock once its retries are spent', async () => {
    const place = vi.fn<() => Promise<string>>().mockRejectedValue(locked())

    await expect(forkRetryWorkerStartWhileBusy([], place, async () => {})).rejects.toThrow(
      'database is locked'
    )
    expect(place).toHaveBeenCalledTimes(BUSY_WORKER_START_RETRY_DELAYS_MS.length + 1)
  })

  it('never tries again once the start made something, or for another error', async () => {
    const made = vi.fn<() => Promise<string>>().mockRejectedValue(locked())
    await expect(
      forkRetryWorkerStartWhileBusy([{ kind: 'worktree' }], made, async () => {})
    ).rejects.toThrow('database is locked')
    expect(made).toHaveBeenCalledTimes(1)

    const other = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('git failed'))
    await expect(forkRetryWorkerStartWhileBusy([], other, async () => {})).rejects.toThrow(
      'git failed'
    )
    expect(other).toHaveBeenCalledTimes(1)
  })
})
