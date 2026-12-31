// BAD-1165 proof, through the real removal: `worktree.rm` over the real RPC dispatcher, on a real
// runtime and store, removes a finished worker workspace whose staged patch landed on main under
// its card and was changed again there, with no --force: it snapshots the files and forces past
// them, as worker-cleanup does. A workspace holding work on no base keeps git's refusal. Git runs
// on real repos; the worker's record is a row in the runtime's own orchestration database.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { FORK_WORKTREE_SNAPSHOT_REF_PREFIX } from '../../../shared/fork/worktree-snapshots'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { loadOrchestrationDbClass } from '../../runtime/orchestration/db/orchestration-db-class'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree'
import { installForkWorktreeSnapshots } from '../worktree-snapshots/worktree-snapshot-service'
import {
  closeWorktreeRemovalRecords,
  setWorktreeRemovalRecordsDirectory
} from '../../workspaces/removal/worktree-removal-table'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

let sandbox: LostWorkSandbox
let repoPath: string
let originPath: string

beforeEach(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-rm-leftovers-'))
  // The app points removal records at its user data folder when it starts.
  setWorktreeRemovalRecordsDirectory(testState.dir)
  sandbox = await createLostWorkSandbox()
  repoPath = (await createLostWorkRepo(sandbox, 'lab')).path
  originPath = join(sandbox.root, 'lab-push')
  await sandbox.run(sandbox.root, 'clone', '-q', join(sandbox.root, 'lab-origin.git'), originPath)
})

afterEach(async () => {
  await closeWorktreeRemovalRecords()
  await closeTestStores()
  removeTreeSync(testState.dir)
  await sandbox.dispose()
})

async function host() {
  // v1.4.313 loads the database code lazily; the host awaits it before a runtime opens one.
  await loadOrchestrationDbClass()
  const store = await createStore()
  store.addRepo(makeRepo({ id: 'repo-lab', path: repoPath, displayName: 'lab' }))
  installForkWorktreeSnapshots(store)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on; the PTY host has no terminals.
  const runtime = new OrcaRuntimeService(store as never, undefined, {
    getLocalProvider: () => ({ listProcesses: async () => [] }) as never
  })
  const db = runtime.parts.orchestration.getOrchestrationDb()
  db.db.exec('PRAGMA foreign_keys = OFF')
  /** A finished worker that created the workspace at `path`. */
  const finishedWorker = (path: string) => {
    const worktreeId = `repo-lab::${path}`
    // Orca made it before the worker started, as worker-start does.
    const madeAt = Date.parse('2026-01-02T01:00:00Z')
    store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
      orcaCreatedAt: madeAt,
      createdAt: madeAt
    })
    const run = db.runs.createRun({
      objective: 'one card',
      coordinatorHandle: 'term_coordinator',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a well-formed pane key; the run only stores it.
      coordinatorPaneKey: 'tab-c::22222222-2222-4222-8222-222222222222' as never
    })
    const task = db.tasks.createTask({ spec: 'one card', runId: run.id })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, effects, updated_at)
         VALUES (?, 'succeeded', ?, ?, '2026-01-02 03:00:00')`
      )
      .run(
        dispatch.id,
        worktreeId,
        JSON.stringify([{ kind: 'worktree', action: 'created_child', id: worktreeId }])
      )
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources
           (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, pane_key,
            release_state, created_at)
         VALUES (?, ?, ?, ?, 'term-worker', 'tab:worker', 'released', '2026-01-02 02:00:00')`
      )
      .run(`r-${dispatch.id}`, dispatch.id, dispatch.id, worktreeId)
    return worktreeId
  }
  const dispatcher = new RpcDispatcher({ runtime, methods: WORKTREE_METHODS })
  const remove = (worktreeId: string) =>
    dispatcher.dispatch({
      id: 'req-rm',
      authToken: 'tok',
      method: 'worktree.rm',
      params: { worktree: `id:${worktreeId}`, waitForBackgroundRemoval: true }
    })
  return { finishedWorker, remove }
}

/** A worker checkout on main whose patch stays staged; main lands it tidied, then changes it again. */
async function landedWorkerCheckout(name: string): Promise<string> {
  const path = join(sandbox.root, name)
  await sandbox.run(repoPath, 'worktree', 'add', '-q', '-b', `wk-${name}`, path, 'main')
  writeFileSync(join(path, 'alpha.txt'), 'alpha\n')
  writeFileSync(join(path, 'beta.txt'), 'beta one\nbeta two\n')
  await sandbox.run(path, 'add', 'alpha.txt', 'beta.txt')
  writeFileSync(join(originPath, 'alpha.txt'), 'alpha\n')
  await commitFile(sandbox, originPath, 'beta.txt', 'beta one\nbeta, tidied\n', 'BAD-7 Land it')
  await sandbox.run(originPath, 'add', 'alpha.txt')
  await sandbox.run(originPath, 'commit', '-q', '--amend', '--no-edit')
  await commitFile(sandbox, originPath, 'beta.txt', 'beta reworded\n', 'BAD-7 Follow-up')
  await sandbox.run(originPath, 'push', '-q', 'origin', 'main')
  await sandbox.run(repoPath, 'fetch', '-q', 'origin')
  return path
}

const snapshots = () =>
  sandbox.run(repoPath, 'for-each-ref', '--format=%(refname)', FORK_WORKTREE_SNAPSHOT_REF_PREFIX)

describe('worktree.rm of a finished worker workspace with landed leftovers', () => {
  it('removes it without --force and keeps a snapshot of the staged files', async () => {
    const { finishedWorker, remove } = await host()
    const path = await landedWorkerCheckout('ropefin')
    const id = finishedWorker(path)
    const reply = await remove(id)
    expect(reply.ok).toBe(true)
    expect(existsSync(path)).toBe(false)
    expect(await snapshots()).not.toBe('')
  })

  it('keeps git refusing when one change is on no base', async () => {
    const { finishedWorker, remove } = await host()
    const path = await landedWorkerCheckout('snakefin')
    writeFileSync(join(path, 'only-here.txt'), 'real work\n')
    const reply = await remove(finishedWorker(path))
    expect(reply.ok).toBe(false)
    expect(existsSync(join(path, 'only-here.txt'))).toBe(true)
  })
})
