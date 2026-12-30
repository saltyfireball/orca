// BAD-2121: a goal waits while its workspace's pull request has checks running or needs a review, or
// while its own check exits 75. The live goal loop, its file, its check runner, a real git checkout
// with a remote, and the stock pull request read feed. Stand-ins: the agent (its idle row, the send,
// the ledger) and the queued GitHub read, which is recorded and answered by the test.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withFlatParts } from '../flat-runtime.test-fixture'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { IdleRecoveryCandidate } from '../idle-recovery/idle-recovery-types'
import type { GoalLoopRuntime } from './goal-service'

const AGENT = 'tab-1:leaf-1'
const WORKTREE = 'repo-1::/checkout'
const MINUTE = 60_000

const lab = vi.hoisted(() => {
  const sent: string[] = []
  const reads: { prKey: string; candidate: unknown }[] = []
  return { data: '', work: '', idleSince: 0, paused: false, spendUsd: 0, sent, reads }
})

vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => lab.data
}))
vi.mock('../pause-all/pause-all-state', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isForkPauseAllEngaged: () => lab.paused
}))
vi.mock('../idle-recovery/idle-recovery-candidates', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listIdleRecoveryCandidatesWith: async () => [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop reads only these fields.
    {
      chatId: 'tab-1:leaf-1',
      kind: 'terminal',
      agent: 'claude',
      cwd: lab.work,
      title: 'demo agent',
      worktreeId: 'repo-1::/checkout',
      idleSince: lab.idleSince,
      backgroundPending: false
    } as IdleRecoveryCandidate
  ]
}))
vi.mock('../agent-guards/agent-guards-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readAgentGuardRows: async () => ({
    chats: [],
    live: new Set(),
    terminals: new Map([['tab-1:leaf-1', 'demo agent']])
  })
}))
vi.mock('../agent-guards/agent-guards-scopes', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  agentGuardSpendOf: () => ({ totalUsd: lab.spendUsd, isWorker: false })
}))
vi.mock('../idle-recovery/idle-recovery-notify', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendForkNotifyTargets: async () => {}
}))
// The test runs each sweep itself: the live timer would add one after 10 s, in a later test too.
vi.mock('../fork-backoff-timer', () => ({ startForkBackoffTimer: () => () => {} }))
vi.mock('./goal-send', () => ({
  sendGoalText: async (_target: unknown, text: string) => {
    lab.sent.push(text)
    lab.idleSince = Date.now() + 1
    return true
  }
}))
vi.mock('../../github/pull-requests/refresh/pr-refresh-coordinator', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  schedulePRWatchRead: (job: { prKey: string }, candidate: unknown) =>
    lab.reads.push({ prKey: job.prKey, candidate })
}))

const git = (...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: lab.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim()

function commitAndPush(text: string): void {
  writeFileSync(join(lab.work, 'code.txt'), text)
  git('add', 'code.txt')
  git('commit', '-qm', text)
  git('push', '-q', 'origin', 'feature')
}

let cache: Record<string, { data: PRInfo | null; fetchedAt: number }> = {}

/** The live loop as a start of the app makes it: new modules over the same data folder. */
async function start() {
  vi.resetModules()
  const live = await import('./goal-live')
  const coordinator = await import('../../github/pull-requests/refresh/pr-refresh-coordinator')
  const repo = { id: 'repo-1', path: lab.work, kind: 'git' }
  const store = {
    getSettings: () => ({}),
    getRepo: () => repo,
    getRepos: () => [repo],
    getGitHubCache: () => ({ pr: cache, issue: {} })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop reads only these of the runtime.
  const runtime = withFlatParts({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      worktree: {
        id: WORKTREE,
        repoId: 'repo-1',
        path: lab.work,
        branch: 'refs/heads/feature',
        git: { branch: 'refs/heads/feature' }
      },
      executionHostId: 'local'
    }),
    getExistingOrchestrationDb: () => null,
    startupWorkerAuthority: { isPending: () => false }
  }) as unknown as GoalLoopRuntime
  live.startForkGoalLoop(runtime)
  const service = live.goalLoopService()
  return {
    service,
    sweep: () => service.sweep(),
    goal: async () => (await service.list()).goals[0]!,
    waiting: live.forkWaitingGoals,
    /** A pull request read of any surface, through the stock feed. */
    read: (pr: Partial<PRInfo>) =>
      coordinator.runHostedPRRead(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed passes the candidate on as is.
        { repoId: 'repo-1', repoPath: lab.work, branch: 'feature' } as GitHubPRRefreshCandidate,
        async () => ({ kind: 'found', pr: pullRequest(pr), fetchedAt: Date.now() })
      )
  }
}

function pullRequest(over: Partial<PRInfo>): PRInfo {
  return {
    number: 12,
    title: 'Demo',
    state: 'open',
    url: 'https://github.com/acme/demo/pull/12',
    checksStatus: 'pending',
    checksSummary: { state: 'pending', total: 2, passed: 1, failed: 0, pending: 1, neutral: 0 },
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: git('rev-parse', 'HEAD'),
    prRepo: { owner: 'acme', repo: 'demo' },
    ...over
  }
}
const GREEN: Partial<PRInfo> = {
  checksStatus: 'success',
  checksSummary: { state: 'success', total: 2, passed: 2, failed: 0, pending: 0, neutral: 0 }
}
const RED: Partial<PRInfo> = {
  checksStatus: 'failure',
  checksSummary: { state: 'failure', total: 2, passed: 1, failed: 1, pending: 0, neutral: 0 }
}

const checksRun = (): number =>
  existsSync(join(lab.data, 'ran.log'))
    ? readFileSync(join(lab.data, 'ran.log'), 'utf8').trim().split('\n').length
    : 0
/** A CI status check: it passes once `green` exists. */
const ciCheck = (): string => `echo x >> '${lab.data}/ran.log'; test -f '${lab.data}/green'`
const turnGreen = (): void => writeFileSync(join(lab.data, 'green'), '')
const after = (ms: number): void => void vi.setSystemTime(Date.now() + ms)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2100, 0, 1) })
  lab.data = mkdtempSync(join(tmpdir(), 'goal-pr-data-'))
  lab.work = mkdtempSync(join(tmpdir(), 'goal-pr-work-'))
  Object.assign(lab, { idleSince: Date.now(), paused: false, spendUsd: 0, sent: [], reads: [] })
  cache = {}
  git('init', '-qb', 'feature')
  git('init', '-q', '--bare', join(lab.data, 'remote.git'))
  git('remote', 'add', 'origin', join(lab.data, 'remote.git'))
  commitAndPush('one')
  after(1000)
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(lab.data, { recursive: true, force: true })
  rmSync(lab.work, { recursive: true, force: true })
})

describe('a goal and its pull request', () => {
  it('sends nothing while the checks run, keeps the wait over a restart, and goes on when they fail', async () => {
    let app = await start()
    await app.read({})
    await app.service.set({ id: AGENT, untilCmd: ciCheck(), maxRounds: 1 })
    const since = Date.now()
    for (let sweep = 0; sweep < 5; sweep += 1) {
      await app.sweep()
      after(10_000)
    }
    expect(lab.sent).toEqual([])
    expect(checksRun()).toBe(1)
    expect(await app.goal()).toMatchObject({
      status: 'active',
      rounds: 0,
      waiting: { kind: 'checks', prNumber: 12, since, until: since + 120 * MINUTE }
    })
    expect(await app.waiting()).toMatchObject([{ id: AGENT, waiting: { prNumber: 12 } }])

    after(30 * MINUTE)
    lab.reads = []
    app = await start()
    await app.sweep()
    // Nothing is known of it after the restart but the wait itself, so it is read once.
    expect(lab.reads.map((read) => read.prKey)).toEqual(['github.com/acme/demo#12'])
    await app.sweep()
    expect(lab.reads).toHaveLength(1)
    expect(lab.sent).toEqual([])
    expect((await app.goal()).waiting?.since).toBe(since)

    await app.read(RED)
    await app.sweep()
    expect(lab.sent).toHaveLength(1)
    expect(await app.goal()).toMatchObject({ status: 'active', rounds: 1 })
    expect((await app.goal()).waiting).toBeUndefined()

    // At its round limit, a last push still gets its checks before the goal is judged.
    commitAndPush('two')
    lab.idleSince = Date.now()
    after(1000)
    await app.read({})
    await app.sweep()
    expect(await app.goal()).toMatchObject({ status: 'active', waiting: { kind: 'checks' } })
    turnGreen()
    await app.read(GREEN)
    await app.sweep()
    expect(await app.goal()).toMatchObject({
      status: 'stopped',
      rounds: 1,
      stop: { reason: 'met' }
    })
    expect(lab.sent).toHaveLength(1)
  })

  it('waits for a due review, and ends the wait at its limit once for that commit', async () => {
    const app = await start()
    await app.read({ ...GREEN, reviewDecision: 'REVIEW_REQUIRED' })
    await app.service.set({ id: AGENT, untilCmd: ciCheck() })
    await app.sweep()
    expect((await app.goal()).waiting).toMatchObject({ kind: 'review' })
    after(119 * MINUTE)
    await app.sweep()
    expect(lab.sent).toEqual([])
    after(2 * MINUTE)
    await app.sweep()
    expect(lab.sent).toHaveLength(1)
    // The agent changed nothing: the same commit is not waited on again, so the stall limit holds.
    after(1000)
    await app.sweep()
    expect(await app.goal()).toMatchObject({ status: 'stopped', stop: { reason: 'no-progress' } })
  })

  it('asks for a fresh read when the last one is older than the turn end', async () => {
    const app = await start()
    await app.read(RED)
    after(1000)
    commitAndPush('two')
    lab.idleSince = Date.now()
    await app.service.set({ id: AGENT, untilCmd: ciCheck() })
    await app.sweep()
    expect(lab.reads).toHaveLength(1)
    expect(lab.sent).toEqual([])
    // No read ever comes: a wait nothing confirmed is short.
    after(3 * MINUTE)
    await app.sweep()
    expect(lab.sent).toHaveLength(1)
  })

  it('does not wait, and asks GitHub nothing, with no known pull request', async () => {
    const app = await start()
    await app.service.set({ id: AGENT, untilCmd: ciCheck() })
    await app.sweep()
    expect(lab.sent).toHaveLength(1)
    expect(lab.reads).toEqual([])
  })

  it('does not wait while the agent has work it did not commit or push', async () => {
    const app = await start()
    await app.read({})
    writeFileSync(join(lab.work, 'code.txt'), 'changed')
    await app.service.set({ id: AGENT, untilCmd: ciCheck() })
    await app.sweep()
    expect(lab.sent).toHaveLength(1)
    git('commit', '-qam', 'local only')
    after(1000)
    await app.sweep()
    expect(lab.sent).toHaveLength(2)
  })

  it('stays held by Pause all, and stops on the budget while it waits', async () => {
    const app = await start()
    await app.read({})
    await app.service.set({ id: AGENT, untilCmd: ciCheck(), budgetUsd: 1 })
    await app.sweep()
    lab.paused = true
    await app.read(RED)
    await app.sweep()
    expect(lab.sent).toEqual([])
    lab.paused = false
    await app.read({})
    lab.spendUsd = 2
    await app.sweep()
    expect(await app.goal()).toMatchObject({ status: 'stopped', stop: { reason: 'budget' } })
  })

  it('waits when the check itself exits 75, asking it once a minute', async () => {
    const app = await start()
    const check = `echo x >> '${lab.data}/ran.log'; test -f '${lab.data}/green' || exit 75`
    await app.service.set({ id: AGENT, untilCmd: check })
    for (let sweep = 0; sweep < 12; sweep += 1) {
      await app.sweep()
      after(10_000)
    }
    expect(checksRun()).toBe(2)
    expect(lab.sent).toEqual([])
    expect(await app.goal()).toMatchObject({ rounds: 0, waiting: { kind: 'command' } })
    turnGreen()
    after(MINUTE)
    await app.sweep()
    expect(await app.goal()).toMatchObject({ status: 'stopped', stop: { reason: 'met' } })
  })
})
