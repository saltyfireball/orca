import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evidenceText } from '#shared/fork/completion-contract'
import { evaluatePrChecks, requiredChecks, rollupChecks, type PrChecksPort } from './pr-checks'

const HEAD = 'a'.repeat(40)

function port(view: unknown, required: string | Error, local = HEAD): PrChecksPort {
  return {
    gh: async (args) => {
      if (args[1] === 'view') {
        return JSON.stringify(view)
      }
      if (required instanceof Error) {
        throw required
      }
      return required
    },
    git: async () => `${local}\n`,
    repositoryOf: async () => null
  }
}

const view = (extra: Record<string, unknown> = {}) => ({
  number: 7,
  state: 'OPEN',
  headRefOid: HEAD,
  statusCheckRollup: [],
  ...extra
})

describe('evaluatePrChecks', () => {
  it('passes when every required check is green on the pushed head', async () => {
    const result = await evaluatePrChecks(
      port(view(), JSON.stringify([{ name: 'ci', bucket: 'pass' }])),
      'feature/x',
      40
    )
    expect(result.ok).toBe(true)
  })

  it('fails and names a failed required check', async () => {
    const result = await evaluatePrChecks(
      port(view(), JSON.stringify([{ name: 'ci', bucket: 'fail' }])),
      'feature/x',
      40
    )
    expect(result).toMatchObject({ ok: false })
    expect(result.pending).toBeUndefined()
    expect(result.output).toContain('ci')
  })

  it('reads the checks from the error when gh exits non-zero while checks run', async () => {
    const error = Object.assign(new Error('exit 8'), {
      stdout: JSON.stringify([{ name: 'ci', bucket: 'pending' }])
    })
    const result = await evaluatePrChecks(port(view(), error), 'feature/x', 40)
    expect(result).toMatchObject({ ok: false, pending: true })
  })

  it('refuses a pull request that is not at the commit the workspace has', async () => {
    const result = await evaluatePrChecks(
      port(view(), JSON.stringify([{ name: 'ci', bucket: 'pass' }]), 'b'.repeat(40)),
      'feature/x',
      40
    )
    expect(result.ok).toBe(false)
    expect(result.output).toContain('Push your latest commit')
  })

  it('refuses a pull request that is not open and a branch it cannot name', async () => {
    expect(
      (await evaluatePrChecks(port(view({ state: 'CLOSED' }), '[]'), 'feature/x', 40)).ok
    ).toBe(false)
    expect((await evaluatePrChecks(port(view(), '[]'), '--help', 40)).ok).toBe(false)
    expect((await evaluatePrChecks(port(view(), '[]'), null, 40)).ok).toBe(false)
  })

  it('falls back to every check on the commit when none is required', async () => {
    const result = await evaluatePrChecks(
      port(
        view({ statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }] }),
        '[]'
      ),
      'feature/x',
      40
    )
    expect(result.ok).toBe(false)
    expect(result.output).toContain('lint')
  })
})

describe('checks that have not reported (BAD-2181)', () => {
  const NOW = Date.parse('2026-01-05T12:00:00Z')
  const minutesAgo = (minutes: number) => NOW - minutes * 60_000
  beforeEach(() => void vi.useFakeTimers({ now: NOW }))
  afterEach(() => void vi.useRealTimers())

  /** A pull request on GitHub: what it reports, what its base requires, when it was pushed. */
  const remote = (
    extra: Record<string, unknown>,
    {
      required = [],
      ruled = [],
      pushed = null
    }: { required?: string[]; ruled?: string[]; pushed?: number | null } = {}
  ): PrChecksPort => ({
    gh: async (args) => {
      if (args[1] === 'view') {
        return JSON.stringify(
          view({
            url: 'https://github.com/acme/app/pull/7',
            baseRefName: 'main',
            headRefName: 'feature/x',
            createdAt: new Date(minutesAgo(60)).toISOString(),
            mergeStateStatus: 'BLOCKED',
            reviewDecision: '',
            ...extra
          })
        )
      }
      if (args[0] === 'api') {
        const ref = {
          refUpdateRule: { requiredStatusCheckContexts: required },
          rules: {
            nodes: [
              { parameters: null },
              { parameters: { requiredStatusChecks: ruled.map((context) => ({ context })) } }
            ]
          }
        }
        return JSON.stringify({ data: { repository: { ref } } })
      }
      return '[]'
    },
    git: async (args) =>
      args[0] === 'for-each-ref'
        ? pushed === null
          ? ''
          : 'refs/remotes/origin/feature/x\n'
        : args[0] === 'log'
          ? `origin/feature/x@{${(pushed ?? 0) / 1000}}\n`
          : `${HEAD}\n`,
    repositoryOf: async () => null
  })
  const undated = [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }]
  const green = [{ ...undated[0], completedAt: new Date(minutesAgo(30)).toISOString() }]
  const check = (port: PrChecksPort) => evaluatePrChecks(port, 'feature/x', 40)

  it('holds a done right after the push, and passes a repository with no CI after the wait', async () => {
    const clean = { mergeStateStatus: 'CLEAN' }
    const held = await check(remote(clean, { pushed: minutesAgo(1) }))
    expect(held).toMatchObject({ ok: false, pending: true })
    expect(held.output).toContain('No check has reported on this commit yet')

    const passed = await check(remote(clean, { pushed: minutesAgo(3) }))
    expect(passed).toMatchObject({ ok: true, noChecks: true })
    expect(evidenceText([passed])).toContain('passed, no checks reported')
  })

  it('counts from the pull request when it opened after the push', async () => {
    const opened = { mergeStateStatus: 'CLEAN', createdAt: new Date(minutesAgo(1)).toISOString() }
    expect(await check(remote(opened, { pushed: minutesAgo(30) }))).toMatchObject({ pending: true })
  })

  it('counts from the merge, whose push to the base branch can start checks (BAD-2232)', async () => {
    const merged = (minutes: number) =>
      remote(
        { state: 'MERGED', number: 9, mergedAt: new Date(minutesAgo(minutes)).toISOString() },
        { pushed: minutesAgo(30) }
      )
    expect(await check(merged(1))).toMatchObject({ ok: false, pending: true })
    expect(await check(merged(3))).toMatchObject({ ok: true, noChecks: true })
  })

  it('counts from the first look when git has no record of the push', async () => {
    const unknown = remote({ mergeStateStatus: 'CLEAN', number: 8 })
    expect(await check(unknown)).toMatchObject({ pending: true })
    vi.setSystemTime(NOW + 2 * 60_000)
    expect(await check(unknown)).toMatchObject({ ok: true, noChecks: true })
  })

  it('names required checks that never reported, from protection and rulesets', async () => {
    const result = await check(
      remote({ statusCheckRollup: green }, { required: ['lint', 'build'], ruled: ['all passed'] })
    )
    expect(result).toMatchObject({ ok: false, pending: true })
    expect(result.output).toContain('Running or not reported: build, all passed')
  })

  it('passes once every required check reported, or GitHub says the rules are met', async () => {
    const rollup = { statusCheckRollup: green }
    expect(await check(remote(rollup, { required: ['lint'] }))).toMatchObject({ ok: true })
    const met = { ...rollup, mergeStateStatus: 'CLEAN' }
    expect(await check(remote(met, { required: ['build'] }))).toMatchObject({ ok: true })
  })

  it('waits on a blocked merge whose rules it cannot read, unless a review explains it', async () => {
    const unreadable = (extra: Record<string, unknown>): PrChecksPort => {
      const known = remote({ statusCheckRollup: green, ...extra })
      return {
        ...known,
        gh: async (args) => {
          if (args[0] === 'api') {
            throw new Error('no access')
          }
          return await known.gh(args)
        }
      }
    }
    expect(await check(unreadable({}))).toMatchObject({ ok: false, pending: true })
    expect(await check(unreadable({ reviewDecision: 'REVIEW_REQUIRED' }))).toMatchObject({
      ok: true
    })
  })

  describe('with none required, a green list can still grow (BAD-2249)', () => {
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
    const run = (name: string, started: number, ended: number) => ({
      name,
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      startedAt: ago(started),
      completedAt: ago(ended)
    })
    const clean = (number: number, statusCheckRollup: unknown[], required: string[] = []) =>
      check(remote({ number, mergeStateStatus: 'CLEAN', statusCheckRollup }, { required }))

    it('holds between a job and the one that needs it, and says what it waits for', async () => {
      const between = await clean(20, [run('build', 900, 5)])
      expect(between).toMatchObject({ ok: false, pending: true })
      expect(between.output).toContain('has stayed the same for 60 seconds, at most 10 minutes')

      const failed = { ...run('test', 4, 1), conclusion: 'FAILURE' }
      expect((await clean(20, [run('build', 900, 5), failed])).pending).toBeUndefined()
    })

    it('passes one quick check once it is a minute old, and required checks at once', async () => {
      expect(await clean(21, [run('lint', 65, 59)])).toMatchObject({ pending: true })
      expect(await clean(21, [run('lint', 66, 60)])).toMatchObject({ ok: true })
      expect(await clean(21, [run('lint', 5, 1)], ['lint'])).toMatchObject({ ok: true })
    })

    it('counts a check without a date from the first look at the list', async () => {
      expect(await clean(22, undated)).toMatchObject({ pending: true })
      vi.setSystemTime(NOW + 60_000)
      expect(await clean(22, undated)).toMatchObject({ ok: true })
    })

    it('stops waiting after ten minutes of a list that keeps changing', async () => {
      const posted = () => [{ context: 'bot', state: 'SUCCESS', startedAt: ago(1) }]
      expect(await clean(23, posted())).toMatchObject({ pending: true })
      vi.setSystemTime(NOW + 10 * 60_000 - 1)
      expect(await clean(23, posted())).toMatchObject({ pending: true })
      // What follows a check that itself ran long gets a wait of its own.
      vi.setSystemTime(NOW + 10 * 60_000)
      expect(await clean(23, [run('build', 540, 2)])).toMatchObject({ pending: true })
      expect(await clean(23, posted())).toMatchObject({ ok: true })
    })
  })
})

describe('the upper pull request of a stack (BAD-2372)', () => {
  type Row = { name: string; conclusion?: string; startedAt?: string; workflowName?: string }
  const long = '2026-01-05T10:00:00Z'
  /** `feature/x` on `feature/base`, whose own pull request is on main. GitHub requires nothing below. */
  const stacked = (
    rows: Row[],
    {
      base = 'feature/base',
      stack = { baseRefName: 'main' },
      required = ['ci'],
      rules = 'readable',
      stackError = null
    }: {
      base?: string
      stack?: { baseRefName: string } | null
      required?: string[]
      rules?: 'readable' | 'hidden'
      stackError?: Error | null
    } = {}
  ): PrChecksPort => ({
    gh: async (args) => {
      if (args[1] === 'view') {
        return JSON.stringify(
          view({
            url: 'https://github.com/acme/app/pull/7',
            baseRefName: base,
            headRefName: 'feature/x',
            createdAt: long,
            mergeStateStatus: 'CLEAN',
            statusCheckRollup: rows.map((row) => ({
              startedAt: long,
              completedAt: long,
              status: row.conclusion ? 'COMPLETED' : 'IN_PROGRESS',
              ...row
            }))
          })
        )
      }
      if (args[0] !== 'api') {
        return '[]'
      }
      if (args.includes('number=7')) {
        if (stackError) {
          throw stackError
        }
        return JSON.stringify({
          data: { repository: { defaultBranchRef: { name: 'main' }, pullRequest: { stack } } }
        })
      }
      const names = args.includes('base=refs/heads/main') ? required : []
      const ref = { refUpdateRule: { requiredStatusCheckContexts: names }, rules: { nodes: [] } }
      return JSON.stringify({ data: { repository: { ref: rules === 'hidden' ? null : ref } } })
    },
    git: async (args) => (args[0] === 'rev-parse' ? `${HEAD}\n` : ''),
    repositoryOf: async () => null
  })
  const check = (port: PrChecksPort) => evaluatePrChecks(port, 'feature/x', 40)
  const lint = { name: 'lint', conclusion: 'SUCCESS' }

  it('is refused on a red check that main requires, by name', async () => {
    const result = await check(stacked([lint, { name: 'ci', conclusion: 'FAILURE' }]))
    expect(result).toMatchObject({ ok: false })
    expect(result.pending).toBeUndefined()
    expect(result.output).toContain('required checks')
    expect(result.output).toContain('Failed: ci')
  })

  it('waits on one that has not started, or runs, though GitHub calls the merge clean', async () => {
    for (const rows of [[lint], [lint, { name: 'ci' }]]) {
      const result = await check(stacked(rows))
      expect(result).toMatchObject({ ok: false, pending: true })
      expect(result.output).toContain('Running or not reported: ci')
    }
  })

  it('passes on the newest run of it, with no word about the stack', async () => {
    const rerun = [
      { name: 'ci', conclusion: 'SUCCESS', startedAt: '2026-01-05T10:30:00Z' },
      { name: 'ci', conclusion: 'FAILURE' }
    ]
    const result = await check(stacked(rerun))
    expect(result).toMatchObject({ ok: true })
    expect(evidenceText([result])).toMatch(/- pr-checks: passed$/u)
  })

  it('judges a pull request straight on main as before', async () => {
    const onMain = { base: 'main' }
    expect(await check(stacked([lint], onMain))).toMatchObject({ ok: true })
    expect(await check(stacked([lint], { ...onMain, stack: null }))).toMatchObject({ ok: true })
    const refused = Object.assign(new Error('no access'), {
      stdout: JSON.stringify({
        data: {
          repository: { defaultBranchRef: { name: 'main' }, pullRequest: { stack: null } }
        },
        errors: [{ path: ['repository', 'pullRequest', 'stack'] }]
      })
    })
    const unread = await check(stacked([lint], { ...onMain, stackError: refused }))
    expect(evidenceText([unread])).toMatch(/- pr-checks: passed$/u)
  })

  it('passes with a plain word when the stack or the rules of its base cannot be read', async () => {
    const hidden = await check(stacked([lint], { rules: 'hidden' }))
    expect(hidden).toMatchObject({ ok: true })
    expect(evidenceText([hidden])).toContain('GitHub did not say what "main", where this stack')
    const unread = await check(stacked([lint], { stackError: new Error('no access') }))
    expect(unread).toMatchObject({ ok: true })
    expect(evidenceText([unread])).toContain('whether this pull request is in a stack (no access)')
  })
})

describe('check readers', () => {
  it('reads rollup items of both shapes', () => {
    expect(
      rollupChecks([
        { name: 'a', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'b', status: 'IN_PROGRESS' },
        { context: 'c', state: 'FAILURE' },
        { context: 'd', state: 'EXPECTED' }
      ]).map((c) => c.state)
    ).toEqual(['pass', 'pending', 'fail', 'pending'])
  })

  it('returns null for text that is not a check list', () => {
    expect(requiredChecks('no required checks reported')).toBeNull()
  })
})
