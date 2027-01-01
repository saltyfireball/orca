// BAD-1981: the release preflight's commit statuses and the release gate.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PREFLIGHT_CONTEXT,
  aggregate,
  gateVerdict,
  ghEnv,
  parseArgs,
  preflightRoles,
  repairCombined,
  reportRole,
  roleContext,
  rolePassed,
  shortDescription
} from './preflight-status.mjs'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const status = (context, state, description = '') => ({ context, state, description })
/** A status as the history endpoint returns it, with the account that set it. */
const setBy = (login, context, state, description = '') => ({
  ...status(context, state, description),
  creator: { login }
})
const PREFLIGHT_LOGIN = 'preflight-bot'

/**
 * A fake `gh api` over one commit's status history, newest first: a POST is set by `login`. The list
 * read back misses the newest `behind` posts, as GitHub's can for a moment (BAD-2390).
 */
function fakeGh(initial = [], { login = PREFLIGHT_LOGIN, behind = 0 } = {}) {
  const posted = []
  const reads = []
  let history = [...initial]
  const gh = (args) => {
    if (args.includes('POST')) {
      const field = (name) => args.find((arg) => arg.startsWith(`${name}=`)).slice(name.length + 1)
      const entry = {
        ...setBy(login, field('context'), field('state'), field('description')),
        id: 1000 + posted.length
      }
      posted.push(entry)
      history = [entry, ...history]
      return entry
    }
    reads.push(args[1])
    if (args[1] === 'user') {
      return { login }
    }
    expect(args[1]).toBe(`repos/owner/repo/commits/${SHA}/statuses?per_page=100`)
    return history.slice(Math.min(behind, posted.length))
  }
  return { gh, posted, reads }
}

describe('preflight status', () => {
  it('combines the role statuses: any failure fails, all success passes, else pending', () => {
    const combine = (statuses) => aggregate(statuses, ['linux', 'mac'], PREFLIGHT_LOGIN)
    const own = (role, ...rest) => setBy(PREFLIGHT_LOGIN, roleContext(role), ...rest)
    expect(combine([])).toEqual({
      state: 'pending',
      description: 'waiting for linux, mac'
    })
    expect(combine([own('linux', 'success')])).toEqual({
      state: 'pending',
      description: 'waiting for mac'
    })
    expect(combine([own('linux', 'success'), own('mac', 'failure', 'the build failed')])).toEqual({
      state: 'failure',
      description: 'mac: the build failed'
    })
    expect(combine([own('linux', 'success'), own('mac', 'success')])).toEqual({
      state: 'success',
      description: 'linux, mac passed'
    })
  })

  it('lets a release through only on a success of the combined context', () => {
    const verdict = (statuses) => gateVerdict(statuses, SHA, PREFLIGHT_LOGIN)
    expect(verdict([])).toMatchObject({ ok: false })
    expect(verdict([]).message).toContain('has not run on this commit')
    expect(
      verdict([setBy(PREFLIGHT_LOGIN, PREFLIGHT_CONTEXT, 'failure', 'linux: sync: Fork tests')])
    ).toEqual({
      ok: false,
      message: `${PREFLIGHT_CONTEXT} is failure on ${SHA}: linux: sync: Fork tests`
    })
    expect(verdict([setBy(PREFLIGHT_LOGIN, PREFLIGHT_CONTEXT, 'pending')]).ok).toBe(false)
    // A role's own success is not the combined one.
    expect(verdict([setBy(PREFLIGHT_LOGIN, roleContext('linux'), 'success')]).ok).toBe(false)
    expect(
      verdict([setBy(PREFLIGHT_LOGIN, PREFLIGHT_CONTEXT, 'success', 'linux, mac passed')])
    ).toEqual({
      ok: true,
      message: `${PREFLIGHT_CONTEXT} passed on ${SHA}, set by ${PREFLIGHT_LOGIN}: linux, mac passed`
    })
    // The login compares as GitHub does, without case.
    expect(verdict([setBy('Preflight-Bot', PREFLIGHT_CONTEXT, 'success')]).ok).toBe(true)
  })

  // BAD-2005: anyone with commit status write could post success; only the preflight's counts.
  it('refuses a success another account set, naming it, even over an earlier real one', () => {
    const forged = setBy('github-actions[bot]', PREFLIGHT_CONTEXT, 'success', 'linux, mac passed')
    const refused = gateVerdict([forged], SHA, PREFLIGHT_LOGIN)
    expect(refused.ok).toBe(false)
    expect(refused.message).toContain(
      `${PREFLIGHT_CONTEXT} success on ${SHA} was set by github-actions[bot], not by ${PREFLIGHT_LOGIN}`
    )
    // The newest status is the one GitHub shows, so a later forged one is refused too.
    const history = [
      setBy('someone-else', PREFLIGHT_CONTEXT, 'success'),
      setBy(PREFLIGHT_LOGIN, PREFLIGHT_CONTEXT, 'failure', 'mac: the build failed')
    ]
    expect(gateVerdict(history, SHA, PREFLIGHT_LOGIN).message).toContain('set by someone-else')
    // A status with no creator is not the preflight's.
    expect(
      gateVerdict([status(PREFLIGHT_CONTEXT, 'success')], SHA, PREFLIGHT_LOGIN).message
    ).toContain('set by an unknown account')
    expect(() => gateVerdict([forged], SHA, ' ')).toThrow(/--login/)
  })

  describe('gate, run as Fork sync runs it, over a stand-in gh', () => {
    const dirs = []
    afterEach(() => {
      for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true })
      }
    })
    const gate = (history, login = PREFLIGHT_LOGIN, extra = [], env = {}) => {
      const dir = mkdtempSync(join(tmpdir(), 'preflight-gate-'))
      dirs.push(dir)
      writeFileSync(join(dir, 'history.json'), JSON.stringify(history))
      // Answers only the history endpoint, as the gate must read the creators from it.
      writeFileSync(
        join(dir, 'gh'),
        `#!/usr/bin/env bash
[ "$2" = "repos/owner/repo/commits/${SHA}/statuses?per_page=100" ] || exit 2
cat "${dir}/history.json"
`
      )
      chmodSync(join(dir, 'gh'), 0o755)
      const args = ['gate', '--sha', SHA, '--repo-slug', 'owner/repo']
      return spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, 'preflight-status.mjs'), ...args, '--login', login, ...extra],
        {
          encoding: 'utf8',
          env: { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: 'workflow-token', ...env }
        }
      )
    }

    it("passes the preflight's own success and refuses one another login set", () => {
      const own = gate([setBy(PREFLIGHT_LOGIN, PREFLIGHT_CONTEXT, 'success', 'linux, mac passed')])
      expect(own.status, own.stdout + own.stderr).toBe(0)
      expect(own.stdout).toContain(
        `${PREFLIGHT_CONTEXT} passed on ${SHA}, set by ${PREFLIGHT_LOGIN}`
      )
      const forged = gate([setBy('a-collaborator', PREFLIGHT_CONTEXT, 'success')])
      expect(forged.status).toBe(1)
      expect(forged.stdout).toContain(
        `::error::${PREFLIGHT_CONTEXT} success on ${SHA} was set by a-collaborator, not by ${PREFLIGHT_LOGIN}`
      )
    })

    // BAD-2019: the one way past the gate is explicit and names who took it.
    it('lets a skip through without reading any status, naming the actor in the log and summary', () => {
      const summaryDir = mkdtempSync(join(tmpdir(), 'preflight-summary-'))
      dirs.push(summaryDir)
      const summary = join(summaryDir, 'summary.md')
      // No status at all: without the skip this fails.
      expect(gate([]).status).toBe(1)
      const skipped = gate([], PREFLIGHT_LOGIN, ['--skip-by', 'release-person'], {
        GITHUB_STEP_SUMMARY: summary
      })
      expect(skipped.status, skipped.stdout + skipped.stderr).toBe(0)
      const notice = `The release preflight gate was skipped for ${SHA} by release-person (skip_preflight)`
      expect(skipped.stdout).toContain(`::warning::${notice}`)
      expect(readFileSync(summary, 'utf8')).toContain(notice)
      const nobody = gate([], PREFLIGHT_LOGIN, ['--skip-by', ' '])
      expect(nobody.status).toBe(1)
      expect(nobody.stderr).toContain('--skip-by names who skipped the gate')
    })

    // BAD-2055: the owner's token is not the preflight's, so its success never counts.
    it('refuses an unset login and the repository owner, naming the setting', () => {
      const unset = gate([setBy('owner', PREFLIGHT_CONTEXT, 'success')], '')
      expect(unset.status).toBe(1)
      expect(unset.stdout).toContain('::error::BLACKFISH_PREFLIGHT_LOGIN is not set')
      for (const login of ['owner', 'Owner']) {
        const owner = gate([setBy('owner', PREFLIGHT_CONTEXT, 'success')], login)
        expect(owner.status).toBe(1)
        expect(owner.stdout).toContain(
          `::error::BLACKFISH_PREFLIGHT_LOGIN names ${login}, the repository's owner`
        )
      }
      // A repository with no preflight machines still releases by the logged skip.
      expect(gate([], '', ['--skip-by', 'release-person']).status).toBe(0)
    })
  })

  it('sets the role, then the combined status, and only once when nothing else moves', () => {
    const { gh, posted } = fakeGh([setBy(PREFLIGHT_LOGIN, roleContext('mac'), 'success')])
    const combined = reportRole({
      slug: 'owner/repo',
      sha: SHA,
      role: 'linux',
      state: 'success',
      description: 'passed in 9m',
      roles: ['linux', 'mac'],
      gh
    })
    expect(combined).toEqual({ state: 'success', description: 'linux, mac passed' })
    expect(posted.map((s) => `${s.context} ${s.state}`)).toEqual([
      `${roleContext('linux')} success`,
      `${PREFLIGHT_CONTEXT} success`
    ])
  })

  // BAD-2390: a list one post behind left the combined status pending for good.
  it('counts the state it just posted when the list read back is behind', () => {
    const own = (context, ...rest) => setBy(PREFLIGHT_LOGIN, context, ...rest)
    const history = [
      own(PREFLIGHT_CONTEXT, 'pending', 'waiting for linux'),
      own(roleContext('mac'), 'success', 'built and checked'),
      own(roleContext('linux'), 'pending', 'running')
    ]
    for (const behind of [1, 2]) {
      const { gh, posted } = fakeGh(history, { behind })
      reportRole({
        slug: 'owner/repo',
        sha: SHA,
        role: 'linux',
        state: 'success',
        description: 'passed in 9m1s',
        roles: ['linux', 'mac'],
        gh
      })
      // Once each: its own combined post counts too when the list does not show it yet.
      expect(posted.map((s) => `${s.context} ${s.state}`)).toEqual([
        `${roleContext('linux')} success`,
        `${PREFLIGHT_CONTEXT} success`
      ])
    }
  })

  it('repairs a combined status that does not match its roles, with one read and no role post', () => {
    const own = (context, ...rest) => setBy(PREFLIGHT_LOGIN, context, ...rest)
    const repair = (history) => {
      const { gh, posted, reads } = fakeGh(history)
      const roles = ['linux', 'mac']
      const account = PREFLIGHT_LOGIN
      const result = repairCombined({ slug: 'owner/repo', sha: SHA, roles, account, gh })
      expect(reads).toHaveLength(1)
      return { result, posted: posted.map((s) => `${s.context} ${s.state}: ${s.description}`) }
    }
    const stuck = [
      own(roleContext('linux'), 'success'),
      own(PREFLIGHT_CONTEXT, 'pending', 'waiting for linux'),
      own(roleContext('mac'), 'success')
    ]
    expect(repair(stuck)).toEqual({
      result: { from: 'pending', to: 'success' },
      posted: [`${PREFLIGHT_CONTEXT} success: linux, mac passed`]
    })
    const nothing = { result: null, posted: [] }
    expect(repair([own(PREFLIGHT_CONTEXT, 'success', 'linux, mac passed'), ...stuck])).toEqual(
      nothing
    )
    // BAD-2055: another account's role success repairs nothing.
    const [, waiting, mac] = stuck
    expect(repair([setBy('owner', roleContext('linux'), 'success'), waiting, mac])).toEqual(nothing)
    expect(repair([setBy('owner', roleContext('linux'), 'success')])).toEqual(nothing)
  })

  // BAD-2055: a role success posted with the owner's token must not come out under the preflight's name.
  it('combines only the role statuses its own account set', () => {
    const report = (history, state = 'success') => {
      const { gh, posted } = fakeGh(history)
      const roles = ['linux', 'mac']
      reportRole({ slug: 'owner/repo', sha: SHA, role: 'linux', state, description: '', roles, gh })
      return posted.at(-1)
    }
    const mac = (login, state) => setBy(login, roleContext('mac'), state, 'mac build')
    const waiting = { context: PREFLIGHT_CONTEXT, state: 'pending', description: 'waiting for mac' }
    expect(report([mac('owner', 'success')])).toMatchObject(waiting)
    // Neither a newer success over the preflight's own pending or failure, nor one with no creator.
    expect(report([mac('owner', 'success'), mac(PREFLIGHT_LOGIN, 'pending')])).toMatchObject(
      waiting
    )
    expect(report([status(roleContext('mac'), 'success')])).toMatchObject(waiting)
    expect(report([mac('owner', 'success'), mac(PREFLIGHT_LOGIN, 'failure')])).toMatchObject({
      state: 'failure',
      description: 'mac: mac build'
    })
    // Its own success counts, and another account's status on top does not undo it.
    const passed = {
      context: PREFLIGHT_CONTEXT,
      state: 'success',
      description: 'linux, mac passed'
    }
    expect(report([mac('Preflight-Bot', 'success')])).toMatchObject(passed)
    expect(report([mac('owner', 'failure'), mac(PREFLIGHT_LOGIN, 'success')])).toMatchObject(passed)
    // The same combined words from another account are set again as its own.
    const forged = setBy('owner', PREFLIGHT_CONTEXT, 'success', 'linux, mac passed')
    expect(report([forged, mac(PREFLIGHT_LOGIN, 'success')])).toMatchObject({
      ...passed,
      creator: { login: PREFLIGHT_LOGIN }
    })
  })

  it('does not combine when GitHub names no creator for its own status', () => {
    const { gh } = fakeGh()
    const nameless = (args) => ({ ...gh(args), creator: null })
    expect(() =>
      reportRole({
        slug: 'owner/repo',
        sha: SHA,
        role: 'linux',
        state: 'success',
        description: '',
        roles: ['linux'],
        gh: nameless
      })
    ).toThrow(/did not name the account/)
  })

  it("takes a role as passed, so the lane skips it, only on its own account's success", () => {
    const passed = (login, env = {}) =>
      rolePassed({
        slug: 'owner/repo',
        sha: SHA,
        role: 'linux',
        gh: fakeGh([setBy(login, roleContext('linux'), 'success')]).gh,
        env
      })
    expect(passed(PREFLIGHT_LOGIN)).toBe(true)
    expect(passed('owner')).toBe(false)
    expect(passed('app[bot]', { BLACKFISH_PREFLIGHT_LOGIN: 'app[bot]' })).toBe(true)
  })

  it('uses its own token for gh when one is set', () => {
    expect(ghEnv({ GH_TOKEN: 'publish', BLACKFISH_PREFLIGHT_GH_TOKEN: 'status' }).GH_TOKEN).toBe(
      'status'
    )
    expect(ghEnv({ GH_TOKEN: 'publish', BLACKFISH_PREFLIGHT_GH_TOKEN: ' ' }).GH_TOKEN).toBe(
      'publish'
    )
  })

  it('reads the roles from the env and refuses odd ones', () => {
    expect(preflightRoles({})).toEqual(['linux', 'mac'])
    expect(preflightRoles({ BLACKFISH_PREFLIGHT_ROLES: 'linux' })).toEqual(['linux'])
    expect(() => preflightRoles({ BLACKFISH_PREFLIGHT_ROLES: 'a b' })).toThrow(/Bad preflight role/)
  })

  it('keeps a description within GitHub limit and parses its arguments', () => {
    expect(shortDescription('x'.repeat(200))).toHaveLength(140)
    expect(
      parseArgs(['gate', '--sha', SHA, '--repo-slug', 'owner/repo', '--login', 'preflight-bot'])
    ).toMatchObject({ command: 'gate', sha: SHA, slug: 'owner/repo', login: 'preflight-bot' })
    expect(() => parseArgs(['gate', '--sha', SHA])).toThrow(/--login/)
    expect(() => parseArgs(['gate', '--sha', SHA, '--login', 'a b'])).toThrow(/--login/)
    expect(
      parseArgs(['gate', '--sha', SHA, '--login', 'preflight-bot', '--skip-by', 'someone']).skipBy
    ).toBe('someone')
    expect(() =>
      parseArgs(['report', '--sha', SHA, '--role', 'linux', '--state', 'success', '--skip-by', 'x'])
    ).toThrow(/--skip-by/)
    expect(() => parseArgs(['gate', '--sha', 'main', '--login', 'x'])).toThrow(/full commit sha/)
    expect(() => parseArgs(['report', '--sha', SHA, '--role', 'linux', '--state', 'done'])).toThrow(
      /--state/
    )
    expect(() => parseArgs(['gate', '--sha', SHA, '--repo-slug', 'a/b;c', '--login', 'x'])).toThrow(
      /Bad repository/
    )
  })
})
