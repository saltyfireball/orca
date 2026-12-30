// BAD-2232: the done of a worker whose branch is pushed to a fork, through the real gate, store and
// repository lookup in a real checkout with an upstream and a fork remote. Only gh itself is replaced,
// by one that picks its repository as gh does: `-R`, a URL, else upstream.
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lastPrResult } from './contract-store'
import { liveGateWorkspace } from './completion-gate-live'
import { readLaterPushHere } from './later-push-read'
import { removeRigFolders, rig } from './remote-owned-contract-rig.test-fixture'

type FakePr = {
  number: number
  state?: string
  head: string
  /** Set when the branch lives in another repository than the pull request. */
  headOwner?: string
  checks?: { name: string; conclusion: string; completedAt?: string }[]
  /** Commit statuses, which a landing service posts on the merged commit. */
  statuses?: { context: string; state: string }[]
  required?: string[]
  /** GitHub does not give the base branch's rules. */
  rulesHidden?: boolean
}

const github = vi.hoisted((): { repos: Record<string, FakePr[]> } => ({ repos: {} }))

function fakeGh(args: string[]): string {
  const { repos } = github
  if (args[0] === 'api') {
    const field = (name: string) =>
      args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1)
    const [pr] = repos[`${field('owner')}/${field('repo')}`] ?? []
    const ref = {
      refUpdateRule: { requiredStatusCheckContexts: pr?.required ?? [] },
      rules: { nodes: [] }
    }
    return JSON.stringify({ data: { repository: { ref: pr?.rulesHidden ? null : ref } } })
  }
  const selector = args[2]
  const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/u.exec(selector)
  const named = args.includes('-R') ? args[args.indexOf('-R') + 1].replace('github.com/', '') : null
  const repo = url?.[1] ?? named ?? 'acme/app'
  const pr = (repos[repo] ?? []).find(({ number, headOwner }) =>
    url || /^\d+$/u.test(selector)
      ? String(number) === (url?.[2] ?? selector)
      : selector === (headOwner ? `${headOwner}:work` : 'work')
  )
  if (!pr) {
    throw new Error(`no pull requests found for branch "${selector}"`)
  }
  const checks = pr.checks ?? []
  if (args[1] === 'checks') {
    const required = checks.filter((check) => pr.required?.includes(check.name))
    return JSON.stringify(
      required.map(({ name, conclusion }) => ({
        name,
        bucket: conclusion === 'SUCCESS' ? 'pass' : 'fail'
      }))
    )
  }
  return JSON.stringify({
    number: pr.number,
    state: pr.state ?? 'OPEN',
    headRefOid: pr.head,
    url: `https://github.com/${repo}/pull/${pr.number}`,
    baseRefName: 'main',
    headRefName: 'work',
    createdAt: '2026-01-05T12:00:00Z',
    mergeStateStatus: 'UNKNOWN',
    statusCheckRollup: [
      ...checks.map((check) => ({
        completedAt: '2026-01-05T12:01:00Z',
        ...check,
        status: 'COMPLETED'
      })),
      ...(pr.statuses ?? []).map((status) => ({ startedAt: '2026-01-05T12:01:00Z', ...status }))
    ]
  })
}

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', async (original) => ({
  ...(await original<object>()),
  ghExecFileAsync: async (args: string[]) => ({ stdout: fakeGh(args), stderr: '' })
}))

const green = [{ name: 'ci', conclusion: 'SUCCESS' }]
const red = [{ name: 'ci', conclusion: 'FAILURE' }]

describe('a pull request in the fork the branch was pushed to (BAD-2232)', () => {
  beforeEach(() => void (github.repos = {}))
  afterEach(() => {
    vi.useRealTimers()
    removeRigFolders()
  })

  /** A worker's Task with `--require-pr-checks`; its checkout has both remotes and a pushed branch. */
  async function worker(repos: (head: string, base: string) => Record<string, FakePr[]>) {
    const r = rig({ git: true, branch: 'work' })
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: r.folder, encoding: 'utf8' }).trim()
    git('remote', 'add', 'origin', 'https://github.com/acme/app.git')
    git('remote', 'add', 'fork', 'https://github.com/dev/app.git')
    git('update-ref', 'refs/remotes/fork/work', 'HEAD')
    github.repos = repos(git('rev-parse', 'HEAD'), git('rev-parse', 'main'))
    const started = await r.startOnHome({ spec: 'work', forkRequirePrChecks: true })
    const done = async () => {
      const answer = await r.workerDone(started.dispatchId)
      return answer.kind === 'answer'
        ? { ok: false, text: answer.receipt.lifecycle.reason }
        : { ok: answer.params.type === 'worker_done', text: String(answer.params.body) }
    }
    const taskId = r.serverDb.dispatches.getDispatchContextById(started.dispatchId)?.task_id ?? ''
    return { r, done, taskId }
  }

  it('settles on the pull request in the fork, and the later-push watch reads that same one', async () => {
    const { r, done, taskId } = await worker((head, base) => ({
      'acme/app': [{ number: 7, head: base, state: 'CLOSED' }],
      'dev/app': [{ number: 7, head, checks: green, required: ['ci'] }]
    }))
    expect(await done()).toMatchObject({ ok: true })
    expect(lastPrResult(r.serverDb, taskId)?.prUrl).toBe('https://github.com/dev/app/pull/7')

    const read = await readLaterPushHere(
      r.serverDb,
      liveGateWorkspace(r.serverRuntime, r.serverDb),
      { taskId, dispatchId: null, worktreeId: 'folder:ws_1', outputLines: 40 }
    )
    expect(read).toMatchObject({ kind: 'pass', prNumber: 7 })
  })

  it('finds a pull request opened from the fork in upstream', async () => {
    const { done } = await worker((head) => ({
      'acme/app': [{ number: 9, head, headOwner: 'dev', checks: green }]
    }))
    expect(await done()).toMatchObject({ ok: true })
  })

  it('turns a done back between a job and the one that needs it, with none required (BAD-2249)', async () => {
    const completedAt = '2026-01-05T12:30:00Z'
    vi.useFakeTimers({ now: Date.parse(completedAt) + 5000, toFake: ['Date'] })
    const { done } = await worker((head) => ({
      'dev/app': [{ number: 7, head, checks: [{ ...green[0], completedAt }] }]
    }))
    const held = await done()
    expect(held.ok).toBe(false)
    expect(held.text).toContain('This repository requires no check')
  })

  it('settles on a pull request merged at the commit of the workspace', async () => {
    const merged = { number: 7, state: 'MERGED' }
    const withRequired = await worker((head) => ({
      'dev/app': [{ ...merged, head, checks: green, required: ['ci'] }]
    }))
    expect(await withRequired.done()).toMatchObject({ ok: true })
    const optionalRed = await worker((head) => ({
      'dev/app': [
        {
          ...merged,
          head,
          checks: [...green, { name: 'lint', conclusion: 'FAILURE' }],
          required: ['ci']
        }
      ]
    }))
    expect(await optionalRed.done()).toMatchObject({ ok: true })
  })

  it('refuses a pull request merged at another commit, and says where', async () => {
    let mergedAt = ''
    const { done } = await worker((_head, base) => {
      mergedAt = base.slice(0, 10)
      return { 'dev/app': [{ number: 7, state: 'MERGED', head: base, checks: green }] }
    })
    const answer = await done()
    expect(answer.ok).toBe(false)
    expect(answer.text).toContain(`Pull request #7 is already merged, at ${mergedAt}`)
  })

  it.each([
    ['failed', { checks: red, required: ['ci'] }, 'Failed: ci'],
    ['failed, none required', { checks: red }, 'Failed: ci'],
    ['never reported', { checks: green, required: ['ci', 'build'] }, 'not reported: build'],
    [
      'not known',
      { checks: green, rulesHidden: true },
      'base branch "main" requires (GitHub did not say'
    ],
    ['not started', {}, 'No check has reported on this commit yet']
  ])('refuses a merged pull request whose checks are %s', async (_name, extra, text) => {
    const { done } = await worker((head) => ({
      'dev/app': [{ number: 7, state: 'MERGED', head, ...extra }]
    }))
    const answer = await done()
    expect(answer.ok).toBe(false)
    expect(answer.text).toContain(text)
  })

  it('follows the statuses a landing gets on the merged commit, through a failure and its retry', async () => {
    let pr: FakePr | null = null
    const { done } = await worker((head) => {
      pr = { number: 7, state: 'MERGED', head }
      return { 'dev/app': [pr] }
    })
    const landing = (state: string) =>
      Object.assign(pr ?? {}, { statuses: [{ context: 'landing/preflight', state }] })

    expect((await done()).text).toContain('No check has reported on this commit yet')
    landing('PENDING')
    expect((await done()).text).toContain('not reported: landing/preflight')
    landing('FAILURE')
    expect((await done()).text).toContain('Failed: landing/preflight')
    landing('PENDING')
    expect((await done()).ok).toBe(false)
    landing('SUCCESS')
    expect(await done()).toMatchObject({ ok: true })
  })

  it('gives up on rules it cannot read: the coordinator is told what was not read', async () => {
    const { done } = await worker((head) => ({
      'dev/app': [{ number: 7, state: 'MERGED', head, checks: green, rulesHidden: true }]
    }))
    for (let report = 0; report < 12; report += 1) {
      expect((await done()).text).toContain('Your done was not accepted')
    }
    const last = await done()
    expect(last.ok).toBe(false)
    expect(last.text).toContain('The worker reported done on Task')
    expect(last.text).toContain('base branch "main" requires (GitHub did not say')
  })
})
