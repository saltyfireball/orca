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
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { registerBoundPty } from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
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
import { showContractOf } from '../completion-contract/contract-show'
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
  // BAD-1589: work past the project's base ref, which the review base is read from.
  git('checkout', '-q', '-b', 'work')
  writeFileSync(join(dir, 'readme.txt'), 'changed\n')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qam',
    'two'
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

type Plain = {
  /** The agent Orca launched in the worker's terminal; none for a plain shell. */
  terminalAgent?: 'claude' | 'codex'
  /** The reviewer the Task names (--review-agent). */
  reviewAgent?: 'claude' | 'codex'
}

/** A --review Task sent by a plain dispatch to a worker terminal, then the worker's done. */
async function plainDispatchDone(options: Plain = {}) {
  const folder = checkout()
  const worktreeId = `repo_1::${folder}`
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  const runtime = new OrcaRuntimeService(partialRuntimeStore({}))
  runtime.parts.crew.setOrchestrationDb(db)
  const ctx = { runtime } satisfies RpcContext
  const runId = db.runs.createRun({
    objective: 'review a plain dispatch',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: COORDINATOR_PANE_KEY
  }).id
  vi.spyOn(runtime.parts.records, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
    handle.startsWith('term_') ? `runtime_test:${handle}:1` : null
  )
  runtime.parts.ptyHost.setPtyController({
    write: vi.fn(),
    kill: vi.fn(),
    getForegroundProcess: async () => options.terminalAgent ?? 'zsh'
  })
  registerBoundPty(runtime, WORKER_PTY_ID, worktreeId, null, {
    tabId: WORKER_TAB_ID,
    leafId: WORKER_LEAF_ID,
    terminalHandle: WORKER_HANDLE,
    ...(options.terminalAgent ? { freshSpawn: true, launchedAgent: options.terminalAgent } : {})
  })
  vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_coord'
      ? COORDINATOR_PANE_KEY
      : handle === WORKER_HANDLE
        ? WORKER_PANE_KEY
        : null
  )
  vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    runtime.parts.records.getTerminalPaneKey(handle)
  )
  vi.spyOn(runtime.parts.input, 'sendTerminalAgentPrompt').mockImplementation(
    async (handle, prompt) => ({
      handle,
      accepted: true,
      bytesWritten: prompt.length
    })
  )

  const { task } = (await call(
    'orchestration.taskCreate',
    {
      spec: 'change the readme',
      run: runId,
      callerTerminalHandle: 'term_coord',
      forkReview: true,
      ...(options.reviewAgent ? { forkReviewAgent: options.reviewAgent } : {})
    },
    ctx
  )) as { task: { id: string } }
  const sent = (await call(
    'orchestration.dispatch',
    // --inject needs a detected agent; a plain shell gets the Task as mail.
    {
      task: task.id,
      to: WORKER_HANDLE,
      from: 'term_coord',
      inject: Boolean(options.terminalAgent)
    },
    ctx
  )) as { dispatch: { id: string } }
  const dispatchId = sent.dispatch.id
  expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toBeFalsy()

  const settings = { ...CLEAN_REVIEWER_SETTINGS }
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => settings,
    getRepo: (id: string) =>
      id === 'repo_1' ? { id, kind: 'git', path: folder, worktreeBaseRef: 'main' } : undefined,
    getRepos: () => [],
    getProjectGroups: () => []
  } as never)
  const looked: string[] = []
  vi.spyOn(runtime.parts.commands, 'resolveRuntimeFileTarget').mockImplementation(
    async (selector) => {
      looked.push(selector)
      return {
        worktree: { repoId: 'repo_1', path: folder, git: { branch: 'main' } },
        executionHostId: 'local'
      } as never
    }
  )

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
  await expect
    .poll(() => listReviewRuns({ db: db.db }, task.id)[0]?.status, { timeout: 15_000 })
    .not.toBe('running')
  return { db, folder, worktreeId, looked, gated, taskId: task.id }
}

describe.skipIf(process.platform === 'win32')('a --review Task sent by plain dispatch', () => {
  it("reviews the checkout of the terminal it went to, with no worker start's row", async () => {
    const { db, folder, worktreeId, looked, gated, taskId } = await plainDispatchDone({
      terminalAgent: 'claude'
    })
    expect(looked).toEqual([`id:${worktreeId}`])
    expect(gated).toMatchObject({
      kind: 'answer',
      receipt: { lifecycle: { action: 'rejected', code: 'review_pending' } }
    })
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder }).toString().trim()
    expect(listReviewRuns({ db: db.db }, taskId).map((run) => run.headSha)).toEqual([head])
  })

  // BAD-1588: the other provider than the agent in the worker's terminal reviews, and the pin holds.
  it.each([
    ['codex', 'claude'],
    ['claude', 'codex']
  ] as const)('a terminal running %s is reviewed by %s', async (terminalAgent, reviewer) => {
    const { db, taskId } = await plainDispatchDone({ terminalAgent })
    const runs = listReviewRuns({ db: db.db }, taskId)
    expect(runs.map((run) => [run.reviewer, run.workerAgent])).toEqual([[reviewer, terminalAgent]])
    expect(showContractOf(db, taskId).review?.agent).toBe(reviewer)
  })

  it('keeps the reviewer the Task names', async () => {
    const { db, taskId } = await plainDispatchDone({ terminalAgent: 'codex', reviewAgent: 'codex' })
    expect(listReviewRuns({ db: db.db }, taskId).map((run) => run.reviewer)).toEqual(['codex'])
  })

  it("reviews on Codex and records that the worker's agent was unknown", async () => {
    const { db, taskId } = await plainDispatchDone()
    const shown = showContractOf(db, taskId).review
    expect(shown?.agent).toBeNull()
    expect(shown?.runs.map((run) => [run.reviewer, run.workerAgent])).toEqual([['codex', '']])
  })
})
