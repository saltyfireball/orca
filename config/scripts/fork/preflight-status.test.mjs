// BAD-1981: the release preflight's commit statuses and the release gate.
import { describe, expect, it } from 'vitest'
import {
  PREFLIGHT_CONTEXT,
  aggregate,
  gateVerdict,
  ghEnv,
  parseArgs,
  preflightRoles,
  reportRole,
  roleContext,
  shortDescription
} from './preflight-status.mjs'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const status = (context, state, description = '') => ({ context, state, description })

/** A fake `gh api` over one commit's statuses: POST adds a status, GET returns the latest per context. */
function fakeGh(initial = []) {
  const posted = []
  let statuses = [...initial]
  const gh = (args) => {
    if (args.includes('POST')) {
      const field = (name) => args.find((arg) => arg.startsWith(`${name}=`)).slice(name.length + 1)
      const entry = status(field('context'), field('state'), field('description'))
      posted.push(entry)
      statuses = [entry, ...statuses.filter((s) => s.context !== entry.context)]
      return {}
    }
    expect(args[1]).toBe(`repos/owner/repo/commits/${SHA}/status?per_page=100`)
    return { statuses }
  }
  return { gh, posted }
}

describe('preflight status', () => {
  it('combines the role statuses: any failure fails, all success passes, else pending', () => {
    const roles = ['linux', 'mac']
    expect(aggregate([], roles)).toEqual({
      state: 'pending',
      description: 'waiting for linux, mac'
    })
    expect(aggregate([status(roleContext('linux'), 'success')], roles)).toEqual({
      state: 'pending',
      description: 'waiting for mac'
    })
    expect(
      aggregate(
        [
          status(roleContext('linux'), 'success'),
          status(roleContext('mac'), 'failure', 'the build failed')
        ],
        roles
      )
    ).toEqual({ state: 'failure', description: 'mac: the build failed' })
    expect(
      aggregate(
        [status(roleContext('linux'), 'success'), status(roleContext('mac'), 'success')],
        roles
      )
    ).toEqual({ state: 'success', description: 'linux, mac passed' })
  })

  it('lets a release through only on a success of the combined context', () => {
    expect(gateVerdict([], SHA)).toMatchObject({ ok: false })
    expect(gateVerdict([], SHA).message).toContain('has not run on this commit')
    expect(
      gateVerdict([status(PREFLIGHT_CONTEXT, 'failure', 'linux: sync: Fork tests')], SHA)
    ).toEqual({
      ok: false,
      message: `${PREFLIGHT_CONTEXT} is failure on ${SHA}: linux: sync: Fork tests`
    })
    expect(gateVerdict([status(PREFLIGHT_CONTEXT, 'pending')], SHA).ok).toBe(false)
    // A role's own success is not the combined one.
    expect(gateVerdict([status(roleContext('linux'), 'success')], SHA).ok).toBe(false)
    expect(gateVerdict([status(PREFLIGHT_CONTEXT, 'success', 'linux, mac passed')], SHA).ok).toBe(
      true
    )
  })

  it('sets the role, then the combined status, and only once when nothing else moves', () => {
    const { gh, posted } = fakeGh([status(roleContext('mac'), 'success')])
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
    expect(parseArgs(['gate', '--sha', SHA, '--repo-slug', 'owner/repo'])).toMatchObject({
      command: 'gate',
      sha: SHA,
      slug: 'owner/repo'
    })
    expect(() => parseArgs(['gate', '--sha', 'main'])).toThrow(/full commit sha/)
    expect(() => parseArgs(['report', '--sha', SHA, '--role', 'linux', '--state', 'done'])).toThrow(
      /--state/
    )
    expect(() => parseArgs(['gate', '--sha', SHA, '--repo-slug', 'a/b;c'])).toThrow(
      /Bad repository/
    )
  })
})
