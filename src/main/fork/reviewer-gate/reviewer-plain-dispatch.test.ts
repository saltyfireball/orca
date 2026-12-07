// BAD-1562: a Task created with --review and sent with a plain `orchestration dispatch --to
// <terminal>` has no worker start, so no worker_dispatches row names its checkout. The gate reads
// the checkout from the terminal the Dispatch went to and reviews it there, instead of escalating
// at once with "could not read the worker checkout". Through the real runtime, the real
// `orchestration.taskCreate` and `orchestration.dispatch` methods and the real done gate; only the
// workspace lookup (a git checkout in a temp folder) and the app's settings are given.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../runtime/rpc/core'
import { COORDINATOR_PANE_KEY } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { forkGateWorkerDone } from '../completion-contract/completion-gate-live'
import { CLEAN_REVIEWER_SETTINGS } from './reviewer-proof.test-fixture'
import { listReviewRuns } from './reviewer-store'

const WORKER_HANDLE = 'term_worker'
const WORKER_PTY_ID = 'pty_worker'
const WORKER_TAB_ID = 'tab_worker'
const WORKER_LEAF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKER_PANE_KEY = `${WORKER_TAB_ID}:${WORKER_LEAF_ID}`

const dbs: OrchestrationDb[] = []
const dirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), 'plain-dispatch-review-'))
  dirs.push(dir)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'readme.txt'), 'start\n')
  git('add', '.')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'one'
  )
  return dir
}

function call(name: string, params: Record<string, unknown>, ctx: RpcContext): Promise<unknown> {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find((entry) => entry.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`Expected ${name}`)
  }
  return Promise.resolve(method.handler(method.params ? method.params.parse(params) : params, ctx))
}

describe.skipIf(process.platform === 'win32')('a --review Task sent by plain dispatch', () => {
  it("reviews the checkout of the terminal it went to, with no worker start's row", async () => {
    const folder = checkout()
    const worktreeId = `repo_1::${folder}`
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const ctx = { runtime } satisfies RpcContext
    const runId = db.createRun({
      objective: 'review a plain dispatch',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE_KEY
    }).id
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle.startsWith('term_') ? `runtime_test:${handle}:1` : null
    )
    runtime.setPtyController({
      write: vi.fn(),
      kill: vi.fn(),
      getForegroundProcess: async () => 'claude'
    })
    runtime.registerPty(WORKER_PTY_ID, worktreeId, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      terminalHandle: WORKER_HANDLE
    })
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? COORDINATOR_PANE_KEY
        : handle === WORKER_HANDLE
          ? WORKER_PANE_KEY
          : null
    )
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
      runtime.getTerminalPaneKey(handle)
    )
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, prompt) => ({
      handle,
      accepted: true,
      bytesWritten: prompt.length
    }))

    const { task } = (await call(
      'orchestration.taskCreate',
      {
        spec: 'change the readme',
        run: runId,
        callerTerminalHandle: 'term_coord',
        forkReview: true
      },
      ctx
    )) as { task: { id: string } }
    const sent = (await call(
      'orchestration.dispatch',
      { task: task.id, to: WORKER_HANDLE, from: 'term_coord', inject: true },
      ctx
    )) as { dispatch: { id: string } }
    const dispatchId = sent.dispatch.id
    expect(db.getWorkerDispatch(dispatchId)).toBeFalsy()

    const settings = { ...CLEAN_REVIEWER_SETTINGS }
    vi.spyOn(runtime, 'requireStore').mockReturnValue({
      getSettings: () => settings,
      getRepo: (id: string) => (id === 'repo_1' ? { id, kind: 'git', path: folder } : undefined),
      getRepos: () => [],
      getProjectGroups: () => []
    } as never)
    const looked: string[] = []
    vi.spyOn(runtime, 'resolveRuntimeFileTarget').mockImplementation(async (selector) => {
      looked.push(selector)
      return {
        worktree: { repoId: 'repo_1', path: folder, git: { branch: 'main' } },
        executionHostId: 'local'
      } as never
    })

    const gated = await forkGateWorkerDone(
      runtime,
      db,
      {
        type: 'worker_done',
        subject: 'done',
        body: 'finished',
        payload: JSON.stringify({ taskId: task.id, outcome: 'succeeded' })
      },
      dispatchId
    )

    expect(looked).toEqual([`id:${worktreeId}`])
    expect(gated).toMatchObject({
      kind: 'answer',
      receipt: { lifecycle: { action: 'rejected', code: 'review_pending' } }
    })
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder }).toString().trim()
    const runs = listReviewRuns({ db: db.db }, task.id)
    expect(runs.map((run) => run.headSha)).toEqual([head])
    await expect
      .poll(() => listReviewRuns({ db: db.db }, task.id)[0]?.status, { timeout: 15_000 })
      .not.toBe('running')
  })
})
