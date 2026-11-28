import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  inRetryWait,
  installCommand,
  parseArgs,
  releasesUrl,
  roleAsset,
  runPass,
  takeLock
} from './dev-lane.mjs'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const NEXT = 'fedcba9876543210fedcba9876543210fedcba98'
const dirs = []

function setup(overrides = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'dev-lane-'))
  dirs.push(stateDir)
  const calls = []
  let main = SHA
  let clock = 1_000_000
  const deps = {
    now: () => clock,
    log: () => {},
    fetchMain: () => main,
    hasAsset: () => false,
    build: (sha) => calls.push(`build ${sha}`),
    install: (target, sha) => calls.push(`install ${target} ${sha}`),
    ...overrides
  }
  const options = (extra = {}) => ({
    role: 'server',
    repo: '/repo',
    installs: ['self', 'host-b'],
    stateDir,
    arch: 'x64',
    remote: 'fork',
    retryMinutes: 30,
    ...extra
  })
  return {
    stateDir,
    calls,
    deps,
    options,
    setMain: (sha) => (main = sha),
    advance: (ms) => (clock += ms)
  }
}

afterEach(() => {
  while (dirs.length) {
    rmSync(dirs.pop(), { recursive: true, force: true })
  }
})

describe('dev-lane', () => {
  it('builds a new commit once and installs it on every target', () => {
    const t = setup()
    const first = runPass(t.options(), t.deps)
    expect(first).toMatchObject({
      sha: SHA,
      built: true,
      installed: ['self', 'host-b'],
      failed: []
    })
    expect(t.calls).toEqual([`build ${SHA}`, `install self ${SHA}`, `install host-b ${SHA}`])
    const second = runPass(t.options(), t.deps)
    expect(second.built).toBe(false)
    expect(t.calls).toHaveLength(3)
    t.setMain(NEXT)
    runPass(t.options(), t.deps)
    expect(t.calls.slice(3)).toEqual([
      `build ${NEXT}`,
      `install self ${NEXT}`,
      `install host-b ${NEXT}`
    ])
  })

  it('does not rebuild when the release already has the role files', () => {
    const t = setup({ hasAsset: () => true })
    runPass(t.options(), t.deps)
    expect(t.calls).toEqual([`install self ${SHA}`, `install host-b ${SHA}`])
  })

  it('retries only the install that failed, after the wait, without rebuilding', () => {
    let fail = true
    const t = setup()
    t.deps.install = (target, sha) => {
      if (target === 'host-b' && fail) {
        throw new Error('host down')
      }
      t.calls.push(`install ${target} ${sha}`)
    }
    const first = runPass(t.options(), t.deps)
    expect(first.failed).toHaveLength(1)
    expect(first.installed).toEqual(['self'])
    fail = false
    expect(runPass(t.options(), t.deps).installed).toEqual([])
    t.advance(31 * 60_000)
    const retry = runPass(t.options(), t.deps)
    expect(retry).toMatchObject({ built: false, installed: ['host-b'], failed: [] })
    expect(t.calls.filter((call) => call.startsWith('build'))).toHaveLength(1)
  })

  it('records a failed build, waits, and lets a newer commit go at once', () => {
    let broken = true
    const t = setup()
    t.deps.build = (sha) => {
      if (broken) {
        throw new Error('compile error')
      }
      t.calls.push(`build ${sha}`)
    }
    expect(runPass(t.options(), t.deps).failed).toHaveLength(1)
    expect(t.calls).toEqual([])
    broken = false
    expect(runPass(t.options(), t.deps).built).toBe(false)
    t.setMain(NEXT)
    expect(runPass(t.options(), t.deps)).toMatchObject({ built: true, failed: [] })
  })

  it('publishes only when there is nothing to install on', () => {
    const t = setup()
    runPass(t.options({ installs: [] }), t.deps)
    expect(t.calls).toEqual([`build ${SHA}`])
  })

  it('leaves a pass that holds the lock alone', () => {
    const t = setup()
    writeFileSync(join(t.stateDir, 'lock.pid'), `${process.ppid}\n`)
    expect(takeLock(t.stateDir)).toBe(false)
    expect(runPass(t.options(), t.deps).sha).toBe(null)
    writeFileSync(join(t.stateDir, 'lock.pid'), '999999999\n')
    expect(takeLock(t.stateDir)).toBe(true)
    expect(readFileSync(join(t.stateDir, 'lock.pid'), 'utf8').trim()).toBe(String(process.pid))
  })

  it('points self at the dev release by environment and a remote host by option', () => {
    expect(releasesUrl(SHA)).toBe(
      'https://github.com/saltyfireball/orca/releases/download/dev-0123456789ab'
    )
    expect(installCommand('self', SHA, { supportsReleasesFlag: false })).toEqual({
      args: ['install', '--update-app', '--no-pair'],
      env: { ORCA_SERVER_BLACKFISH_RELEASES: releasesUrl(SHA) }
    })
    expect(installCommand('host-b', SHA, { supportsReleasesFlag: true }).args).toEqual([
      'install',
      'host-b',
      '--update-app',
      '--no-pair',
      '--releases',
      releasesUrl(SHA)
    ])
    expect(installCommand('host-b', SHA, { supportsReleasesFlag: false })).toBe(null)
  })

  it('parses and refuses arguments', () => {
    const parsed = parseArgs(['mac', '--repo', '/r', '--install', 'self', '--install', 'host-b'], {
      HOME: '/h'
    })
    expect(parsed).toMatchObject({
      role: 'mac',
      repo: '/r',
      installs: ['self', 'host-b'],
      stateDir: '/h/.local/state/blackfish-dev-lane'
    })
    expect(() => parseArgs(['mac'])).toThrow('--repo')
    expect(() => parseArgs(['linux', '--repo', '/r'])).toThrow('Usage')
    expect(() => parseArgs(['mac', '--repo', '/r', '--install', '-oProxyCommand=x'])).toThrow(
      'Bad install target'
    )
    expect(() => parseArgs(['mac', '--repo', '/r', '--x', '1'])).toThrow('Unknown argument')
    expect(roleAsset('mac', 'x64')).toBe('latest-mac.yml')
    expect(roleAsset('server', 'arm64')).toBe('orca-server-linux-arm64.tar.gz')
    expect(inRetryWait({ failedSha: SHA, failedAt: 0 }, SHA, 60_000, 30)).toBe(true)
    expect(inRetryWait({ failedSha: SHA, failedAt: 0 }, NEXT, 60_000, 30)).toBe(false)
  })
})
