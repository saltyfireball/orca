import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PREFLIGHT_ROLE,
  inRetryWait,
  installCommand,
  installWaitArgs,
  installWaitVerdict,
  laneLogHint,
  parseArgs,
  releasesUrl,
  roleAsset,
  runLane,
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
    phase: (name) => calls.push(`phase ${name}`),
    phaseSummary: () => '',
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
    expect(t.calls.filter((call) => !call.startsWith('phase'))).toEqual([
      `build ${SHA}`,
      `install self ${SHA}`,
      `install host-b ${SHA}`
    ])
    const second = runPass(t.options(), t.deps)
    expect(second.built).toBe(false)
    t.setMain(NEXT)
    const before = t.calls.length
    runPass(t.options(), t.deps)
    expect(t.calls.slice(before).filter((call) => !call.startsWith('phase'))).toEqual([
      `build ${NEXT}`,
      `install self ${NEXT}`,
      `install host-b ${NEXT}`
    ])
  })

  it('does not rebuild when the release already has the role files', () => {
    const t = setup({ hasAsset: () => true })
    runPass(t.options(), t.deps)
    expect(t.calls.filter((call) => !call.startsWith('phase'))).toEqual([
      `install self ${SHA}`,
      `install host-b ${SHA}`
    ])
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
    expect(t.calls.filter((call) => !call.startsWith('phase'))).toEqual([])
    broken = false
    expect(runPass(t.options(), t.deps).built).toBe(false)
    t.setMain(NEXT)
    expect(runPass(t.options(), t.deps)).toMatchObject({ built: true, failed: [] })
  })

  it('publishes only when there is nothing to install on', () => {
    const t = setup()
    runPass(t.options({ installs: [] }), t.deps)
    expect(t.calls.filter((call) => !call.startsWith('phase'))).toEqual([`build ${SHA}`])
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

  it('lets go of the pass lock before it installs, so the next commit builds during a long install', () => {
    const t = setup()
    const lockFile = join(t.stateDir, 'lock.pid')
    let lockedDuringInstall = null
    let nested = null
    t.deps.install = (target, sha) => {
      lockedDuringInstall = existsSync(lockFile)
      if (sha === SHA && target === 'self') {
        t.setMain(NEXT)
        // Another process of the lane holds the install lock while this install runs.
        writeFileSync(join(t.stateDir, 'install-lock.pid'), `${process.ppid}\n`)
        nested = runPass(t.options({ installs: ['self'] }), t.deps)
      }
      t.calls.push(`install ${target} ${sha}`)
    }
    runPass(t.options({ installs: ['self'] }), t.deps)
    expect(lockedDuringInstall).toBe(false)
    expect(nested).toMatchObject({ sha: NEXT, built: true, installed: [] })
    const order = t.calls.filter((call) => !call.startsWith('phase'))
    expect(order).toEqual([`build ${SHA}`, `build ${NEXT}`, `install self ${SHA}`])
    rmSync(join(t.stateDir, 'install-lock.pid'), { force: true })
    expect(runPass(t.options({ installs: ['self'] }), t.deps).installed).toEqual(['self'])
  })

  it('publishes a commit before any install of it starts', () => {
    const t = setup()
    runPass(t.options(), t.deps)
    const steps = t.calls.filter((call) => !call.startsWith('phase'))
    expect(steps[0]).toBe(`build ${SHA}`)
    expect(steps.slice(1).every((step) => step.startsWith('install'))).toBe(true)
  })

  it('follows the remote: a moved main runs a pass at once, then the follow ends when it stays put', () => {
    const t = setup()
    let polls = 0
    t.deps.sleep = (ms) => {
      polls += 1
      t.advance(ms)
      if (polls === 2) {
        t.setMain(NEXT)
      }
    }
    t.deps.remoteHead = () => (polls >= 2 ? NEXT : SHA)
    const result = runLane(t.options({ followMinutes: 1, pollSeconds: 15 }), t.deps)
    const builds = t.calls.filter((call) => call.startsWith('build'))
    expect(builds).toEqual([`build ${SHA}`, `build ${NEXT}`])
    expect(result.sha).toBe(NEXT)
    expect(polls).toBeGreaterThan(2)
  })

  it('does not install on self while its server still runs agent turns, and retries after the wait', () => {
    // BAD-1211: what `orca servers install-wait --json` prints when its wait runs out.
    let reply = {
      status: 1,
      stdout: JSON.stringify({
        outcome: 'gave-up',
        busy: 1,
        waitMinutes: 30,
        chats: [{ sessionId: 'chat-1', workspace: 'reef', activity: 'turn:Bash' }]
      })
    }
    const t = setup()
    t.deps.waitForAgents = (target) => {
      const args = installWaitArgs(target, null)
      if (!args) {
        return
      }
      t.calls.push(`wait ${target} ${args.join(' ')}`)
      const verdict = installWaitVerdict(reply)
      if (!verdict.go) {
        throw new Error(verdict.note)
      }
    }
    const logged = []
    t.deps.log = (line) => logged.push(line)
    const first = runPass(t.options(), t.deps)
    expect(logged).toContainEqual(
      expect.stringContaining(
        '1 agent turns still running after 30 minutes: reef chat-1 (turn:Bash)'
      )
    )
    expect(first).toMatchObject({
      installed: ['host-b'],
      failed: ['install of dev-0123456789ab on self']
    })
    expect(
      t.calls.filter((call) => !call.startsWith('phase') && !call.startsWith('build'))
    ).toEqual(['wait self servers install-wait --source dev-lane --json', `install host-b ${SHA}`])
    reply = {
      status: 0,
      stdout: JSON.stringify({ outcome: 'idle', busy: 0, waitMinutes: 30, chats: [] })
    }
    t.advance(31 * 60_000)
    expect(runPass(t.options(), t.deps)).toMatchObject({ installed: ['self'], failed: [] })
  })

  it('logs why an install went ahead past the cap, and the chats chat survive keeps (BAD-1261)', () => {
    const verdict = installWaitVerdict({
      status: 0,
      stdout: JSON.stringify({
        outcome: 'idle',
        busy: 0,
        waitMinutes: 30,
        chats: [],
        kept: 2,
        deferredMinutes: 121,
        capMinutes: 120,
        capped: true,
        passed: [{ sessionId: 'chat-7', workspace: 'reef', activity: 'turn' }]
      })
    })
    expect(verdict).toEqual({
      go: true,
      note: 'installs held off 121 minutes, past the 120-minute cap: going ahead with no cut chat inside a tool call; it cuts reef chat-7 (turn); 2 working chats survive the restart'
    })
    expect(
      installWaitVerdict({
        status: 0,
        stdout: JSON.stringify({ outcome: 'idle', busy: 0, chats: [], kept: 1, passed: [] })
      }).note
    ).toBe(
      'no agent turn the restart would cut is running on this server; 1 working chats survive the restart'
    )
  })

  it('reads the install wait: only a server that says its turns still run holds the install', () => {
    expect(
      installWaitVerdict({ status: 0, stdout: '{"outcome":"idle","busy":0,"chats":[]}' }).go
    ).toBe(true)
    expect(
      installWaitVerdict({
        error: Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })
      })
    ).toMatchObject({ go: true, note: expect.stringContaining('ENOENT') })
    expect(
      installWaitVerdict({ status: 1, stdout: '', stderr: 'Error: runtime unreachable\n' })
    ).toMatchObject({ go: true, note: expect.stringContaining('runtime unreachable') })
    expect(
      installWaitVerdict({
        status: 1,
        stdout: JSON.stringify({
          ok: false,
          error: { message: 'Unknown command: servers install-wait' }
        })
      })
    ).toMatchObject({ go: true, note: expect.stringContaining('Unknown command') })
    expect(installWaitArgs('host-b', 5)).toBe(null)
    expect(installWaitArgs('self', 5)).toEqual([
      'servers',
      'install-wait',
      '--source',
      'dev-lane',
      '--json',
      '--wait',
      '5'
    ])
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
    expect(parseArgs(['mac', '--repo', '/r', '--agent-wait-minutes', '10']).agentWaitMinutes).toBe(
      10
    )
    expect(() => parseArgs(['mac', '--repo', '/r', '--agent-wait-minutes', '-1'])).toThrow(
      'whole number'
    )
    expect(roleAsset('mac', 'x64')).toBe('latest-mac.yml')
    expect(roleAsset('server', 'arm64')).toBe('orca-server-linux-arm64.tar.gz')
    expect(inRetryWait({ failedSha: SHA, failedAt: 0 }, SHA, 60_000, 30)).toBe(true)
    expect(inRetryWait({ failedSha: SHA, failedAt: 0 }, NEXT, 60_000, 30)).toBe(false)
  })

  // BAD-1981: the mac build is the Mac half of the release preflight.
  it('reports the build on the commit: pending, then success or failure', () => {
    const reports = []
    const report = (sha, state, what) => reports.push(`${sha.slice(0, 4)} ${state} ${what}`)
    const t = setup({ report })
    runPass(t.options({ role: 'mac', installs: [] }), t.deps)
    expect(reports).toEqual(['0123 pending building', '0123 success built and checked'])
    reports.length = 0
    t.setMain(NEXT)
    t.deps.build = () => {
      throw new Error('verify-built-modules-load failed')
    }
    expect(runPass(t.options({ role: 'mac', installs: [] }), t.deps).failed).toHaveLength(1)
    expect(reports).toEqual(['fedc pending building', 'fedc failure the build failed'])
  })

  it('reports a commit already built as passed, without building it', () => {
    const reports = []
    const t = setup({ hasAsset: () => true, report: (sha, state) => reports.push(state) })
    runPass(t.options({ role: 'mac', installs: [] }), t.deps)
    expect(reports).toEqual(['success'])
    expect(t.calls.filter((call) => call.startsWith('build'))).toEqual([])
  })

  // BAD-2390: a combined status left behind its roles is repaired later, never by a second check.
  it('repairs the combined status on a pass with nothing to build, without building', () => {
    const repaired = []
    const t = setup({ repairStatus: (sha) => repaired.push(sha) })
    const pass = () => runPass(t.options({ role: 'preflight', installs: [] }), t.deps)
    const builds = () => t.calls.filter((call) => call.startsWith('build')).length
    pass()
    expect([builds(), repaired]).toEqual([1, []])
    pass()
    expect([builds(), repaired]).toEqual([1, [SHA]])
    // Also while a failed commit waits for its retry.
    t.setMain(NEXT)
    t.deps.build = () => {
      throw new Error('a step failed')
    }
    pass()
    expect(repaired).toEqual([SHA])
    pass()
    expect(repaired).toEqual([SHA, NEXT])
  })

  it('takes the preflight role, which installs nothing, and a status switch', () => {
    expect(parseArgs(['preflight', '--repo', '/r'])).toMatchObject({
      role: 'preflight',
      status: true
    })
    expect(parseArgs(['mac', '--repo', '/r', '--status', 'off']).status).toBe(false)
    expect(() => parseArgs(['mac', '--repo', '/r', '--status', 'maybe'])).toThrow(/on or off/)
    expect(() => parseArgs(['preflight', '--repo', '/r', '--install', 'self'])).toThrow(
      /installs nothing/
    )
    expect(PREFLIGHT_ROLE).toEqual({ mac: 'mac', preflight: 'linux' })
    expect(laneLogHint('/home/u/.local/state/lane', 'mac', '/home/u')).toBe(
      '~/.local/state/lane/mac.log'
    )
  })
})
