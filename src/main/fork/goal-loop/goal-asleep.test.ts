// BAD-2140: a goal that waits for its pull request goes on after its chat was put to sleep. The live
// goal loop, the real candidate list and send, and a real chat host whose own idle sweep stops the
// chat. Stand-ins: the provider under the host, the runtime's agent row, and the GitHub answer.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { withFlatParts } from '../flat-runtime.test-fixture'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubPRRefreshCandidate } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/chat-pane-address'
import { runHostedPRRead } from '../../github/pull-requests/refresh/pr-refresh-coordinator'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as CHAT,
  hostTestAttachParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  type RestTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { setForkAgentGuardHeld } from '../agent-guards/agent-guards-holds'
import { goalLoopService, startForkGoalLoop } from './goal-live'
import type { GoalLoopRuntime } from './goal-service'

const MINUTE = 60_000

const lab = vi.hoisted(() => ({ data: '', work: '', paused: false }))

vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => lab.data
}))
vi.mock('../pause-all/pause-all-state', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isForkPauseAllEngaged: () => lab.paused
}))
// The test runs each sweep itself: the live timer would add one after 10 s, in a later test too.
vi.mock('../fork-backoff-timer', () => ({ startForkBackoffTimer: () => () => {} }))

let rig: RestTestRig
let idleSince = 0
// The process keeps its pull request reads by repository, so each case has its own.
let cases = 0
let repoId = ''

const git = (...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: lab.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim()

function after(ms: number): void {
  vi.setSystemTime(Date.now() + ms)
  rig.clock.now = Date.now()
}

const readPullRequest = (over: Partial<PRInfo>) =>
  runHostedPRRead(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed passes the candidate on as is.
    { repoId, repoPath: lab.work, branch: 'feature' } as GitHubPRRefreshCandidate,
    async () => ({
      kind: 'found',
      fetchedAt: Date.now(),
      pr: {
        number: 12,
        title: 'Demo',
        state: 'open',
        url: 'https://github.com/acme/demo/pull/12',
        checksStatus: 'success',
        checksSummary: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, neutral: 0 },
        updatedAt: '',
        mergeable: 'MERGEABLE',
        headSha: git('rev-parse', 'HEAD'),
        prRepo: { owner: 'acme', repo: 'demo' },
        ...over
      }
    })
  )

const sentTexts = (): string[] =>
  rig.adapter.dispatch.mock.calls.map(([call]) => JSON.stringify(call.body))
const awake = (): boolean => rig.host.loadedSessionIds().includes(CHAT)
const goal = async () => (await goalLoopService().list()).goals[0]!
const sweep = () => goalLoopService().sweep()

/** Sets a goal that waits for a review, then lets the host's idle sweep stop the chat. */
async function waitThenSleep(): Promise<void> {
  await readPullRequest({ reviewDecision: 'REVIEW_REQUIRED' })
  await goalLoopService().set({ id: CHAT, untilCmd: `test -f '${lab.data}/${repoId}.ok'` })
  await sweep()
  expect((await goal()).waiting).toMatchObject({ kind: 'review', prNumber: 12 })
  after(16 * MINUTE)
  await vi.waitFor(() => expect(awake()).toBe(false), 5000)
}

// One fake clock for the file: and one data folder: the loop's service keeps the first of each it is given.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  lab.data = mkdtempSync(join(tmpdir(), 'goal-asleep-data-'))
})
afterAll(() => {
  vi.useRealTimers()
  rmSync(lab.data, { recursive: true, force: true })
})

beforeEach(async () => {
  vi.setSystemTime(HOST_TEST_NOW)
  repoId = `repo-${++cases}`
  lab.work = mkdtempSync(join(tmpdir(), 'goal-asleep-work-'))
  lab.paused = false
  git('init', '-qb', 'feature')
  git('init', '-q', '--bare', join(lab.data, `${repoId}.git`))
  git('remote', 'add', 'origin', join(lab.data, `${repoId}.git`))
  writeFileSync(join(lab.work, 'code.txt'), 'one')
  git('add', 'code.txt')
  git('commit', '-qm', 'one')
  git('push', '-q', 'origin', 'feature')

  rig = await createRestTestRig({ idleSweep: { intervalMs: 5, idleMs: () => 15 * MINUTE } })
  setStructuredAgentSessionHost(rig.host)
  expect(await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null))).toMatchObject({
    ok: true
  })
  idleSince = Date.now()
  after(MINUTE)

  const repo = { id: repoId, path: lab.work, kind: 'git' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loop reads only these of the runtime.
  const runtime = withFlatParts({
    requireStore: () => ({
      getSettings: () => ({}),
      getRepo: () => repo,
      getRepos: () => [repo],
      getGitHubCache: () => ({ pr: {}, issue: {} })
    }),
    getWorktreePs: async () => ({
      worktrees: [
        {
          worktreeId: `${repoId}::/checkout`,
          displayName: 'demo',
          repo: 'demo',
          path: lab.work,
          agents: [
            {
              paneKey: `${structuredAgentSessionTabId(CHAT)}:leaf-1`,
              parentPaneKey: null,
              state: rig.adapter.dispatch.mock.calls.length > 0 ? 'working' : 'done',
              agentType: 'codex',
              prompt: 'open a pull request',
              stateStartedAt: idleSince,
              updatedAt: idleSince
            }
          ]
        }
      ]
    }),
    resolveRuntimeFileTarget: async () => ({
      worktree: {
        id: `${repoId}::/checkout`,
        repoId,
        path: lab.work,
        branch: 'refs/heads/feature',
        git: { branch: 'refs/heads/feature' }
      },
      executionHostId: 'local'
    }),
    getExistingOrchestrationDb: () => null,
    startupWorkerAuthority: { isPending: () => false }
  }) as unknown as GoalLoopRuntime
  startForkGoalLoop(runtime)
})

afterEach(async () => {
  await goalLoopService().clear(CHAT)
  setForkAgentGuardHeld([])
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  rmSync(lab.work, { recursive: true, force: true })
})

it('goes on when the pull request is approved while the chat sleeps, once no pause holds it', async () => {
  await waitThenSleep()
  // Many looks at a sleeping chat: still waiting, never lost, and nothing wakes it.
  for (let look = 0; look < 16; look += 1) {
    await sweep()
  }
  expect(await goal()).toMatchObject({ status: 'active', waiting: { kind: 'review' } })
  expect(awake()).toBe(false)

  after(9 * MINUTE)
  await readPullRequest({ reviewDecision: 'APPROVED' })
  lab.paused = true
  await sweep()
  lab.paused = false
  setForkAgentGuardHeld([CHAT])
  await sweep()
  expect(sentTexts()).toEqual([])
  expect(awake()).toBe(false)

  setForkAgentGuardHeld([])
  await sweep()
  expect(sentTexts()).toHaveLength(1)
  expect(sentTexts()[0]).toContain('Goal not met yet (round 1 of 10)')
  expect(await goal()).toMatchObject({ status: 'active', rounds: 1 })
})

it('ends the wait at its limit while the chat sleeps, and the message says why', async () => {
  await waitThenSleep()
  after(105 * MINUTE)
  await sweep()
  expect(sentTexts()).toHaveLength(1)
  expect(sentTexts()[0]).toContain(
    'Orca stopped waiting for a review of pull request #12 after 120 minutes.'
  )
})

it('is met without waking the chat', async () => {
  await waitThenSleep()
  writeFileSync(join(lab.data, `${repoId}.ok`), '')
  await readPullRequest({ reviewDecision: 'APPROVED' })
  await sweep()
  expect(await goal()).toMatchObject({ status: 'stopped', stop: { reason: 'met' } })
  expect(sentTexts()).toEqual([])
  expect(awake()).toBe(false)
})
