#!/usr/bin/env node
// Dev build lane trigger (BAD-905, FORK.md "Dev build lane"): one pass of "is there a new commit on
// the fork's main that this machine has not built and installed". A timer on the build host runs
// it every few minutes; each pass costs one `git fetch` when nothing is new.
//
//   node config/scripts/fork/dev-lane.mjs mac|server|preflight --repo DIR [--install TARGET]... [options]
//
//   --repo DIR        a checkout of the fork that belongs to the lane (it is detached to the
//                     commit being built, so nothing else may live in it)
//   --install TARGET  `self` installs on this machine, any other name is an `orca-server` host
//                     alias; repeatable. Without --install the build is published only.
//   --state-dir DIR   default ~/.local/state/blackfish-dev-lane
//   --arch ARCH       server only: x64 or arm64 (default the machine's)
//   --remote NAME     the git remote of the fork (default fork)
//   --retry-minutes N wait before trying a commit that failed again (default 30)
//   --follow-minutes N after a pass, keep watching the remote's main for N minutes and run a pass
//                     the moment it moves, instead of waiting for the next timer tick (default 0)
//   --poll-seconds N  how often --follow-minutes looks at the remote (default 15)
//   --agent-wait-minutes N
//                     before installing on `self`, how long to wait for this machine's server to
//                     finish its running agent turns (default: the server's own setting, 30)
//   --status on|off   mac: set the commit status blackfish/preflight/mac from the build (default on)
//
// BAD-1981 (FORK.md "Release preflight"): the `mac` build is the Mac half of the release preflight.
// Its result is set on the commit as blackfish/preflight/mac (pending when the build starts, then
// success or failure naming the lane's log), and the combined blackfish/preflight is worked out
// again (preflight-status.mjs). The `preflight` role is the Linux half: its "build" is
// `release-preflight.mjs run linux --report` on the commit, which sets blackfish/preflight/linux
// itself; it installs nothing, and a commit whose linux status is already success is skipped.
// BAD-2390: a pass of either that has nothing to build reads the commit's statuses once and sets the
// combined one again when it does not match the roles (a report over a list that was behind).
//
// A pass: fetch; take the commit the remote's main is at; build and publish it unless its dev
// release already has this role's files (a rerun after a failed install does not rebuild); then
// install on each target that is not on it yet. The build runs under the pass lock; the lock is
// let go once the build is published (BAD-992), so an install that waits for running work to end
// never holds up the next commit's build. Installs take their own lock: a pass that finds it held
// leaves them to the pass that has it. Each step is recorded in the state file only when it
// succeeded, so a failure is retried after --retry-minutes and a newer commit replaces it at once.
// Builds queue behind other builds through `gate` (dev-build.mjs). Every log line is stamped with
// the time and each phase (fetch, build, install per target) reports its length.
//
// BAD-1211: orca-server replaces the install and restarts the service, which cuts every running
// turn (and the background commands it started) on that server. Before installing on `self` a pass
// runs `orca servers install-wait` (the CLI from ORCA_CLI, default `orca` on PATH): the server
// waits until no turn runs and records the install in its trace. A wait that runs out fails the
// target, so it is tried again after --retry-minutes. A server that does not answer (down, or a
// build without the command) is installed on at once, as before.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEV_RELEASE_REPO, devTag } from './dev-build.mjs'
import { createPhaseTimer } from './phase-timing.mjs'
import {
  DEFAULT_STATUS_REPO,
  PREFLIGHT_CONTEXT,
  preflightAccount,
  preflightRoles,
  repairCombined,
  reportRole,
  rolePassed
} from './preflight-status.mjs'

export const DEFAULT_RETRY_MINUTES = 30
export const DEFAULT_POLL_SECONDS = 15
const ROLES = ['mac', 'server', 'preflight']
/** The preflight role each lane role reports as; the server lane reports none. */
export const PREFLIGHT_ROLE = { mac: 'mac', preflight: 'linux' }

export function releasesUrl(sha) {
  return `https://github.com/${DEV_RELEASE_REPO}/releases/download/${devTag(sha)}`
}

/** The asset a role's build leaves in a dev release; its presence means the build is done. */
export function roleAsset(role, arch) {
  return role === 'mac' ? 'latest-mac.yml' : `orca-server-linux-${arch}.tar.gz`
}

export function parseArgs(argv, env = process.env) {
  const [role, ...rest] = argv
  if (!ROLES.includes(role)) {
    throw new Error(`Usage: dev-lane.mjs <${ROLES.join('|')}> --repo DIR [--install TARGET]...`)
  }
  const options = {
    role,
    repo: null,
    installs: [],
    stateDir: join(env.HOME ?? homedir(), '.local/state/blackfish-dev-lane'),
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    remote: 'fork',
    retryMinutes: DEFAULT_RETRY_MINUTES,
    followMinutes: 0,
    pollSeconds: DEFAULT_POLL_SECONDS,
    agentWaitMinutes: null,
    status: true
  }
  const handlers = {
    '--repo': (v) => (options.repo = resolve(v)),
    '--install': (v) => options.installs.push(v),
    '--state-dir': (v) => (options.stateDir = resolve(v)),
    '--arch': (v) => (options.arch = v),
    '--remote': (v) => (options.remote = v),
    '--retry-minutes': (v) => (options.retryMinutes = Number(v)),
    '--follow-minutes': (v) => (options.followMinutes = Number(v)),
    '--poll-seconds': (v) => (options.pollSeconds = Number(v)),
    '--agent-wait-minutes': (v) => (options.agentWaitMinutes = Number(v)),
    '--status': (v) => {
      if (!['on', 'off'].includes(v)) {
        throw new Error('--status must be on or off')
      }
      options.status = v === 'on'
    }
  }
  for (let index = 0; index < rest.length; index += 2) {
    const handler = handlers[rest[index]]
    if (!handler) {
      throw new Error(`Unknown argument "${rest[index]}"`)
    }
    if (rest[index + 1] === undefined) {
      throw new Error(`${rest[index]} needs a value`)
    }
    handler(rest[index + 1])
  }
  if (!options.repo) {
    throw new Error('--repo is required')
  }
  if (!['x64', 'arm64'].includes(options.arch)) {
    throw new Error(`--arch must be x64 or arm64, got ${options.arch}`)
  }
  if (options.role === 'preflight' && options.installs.length > 0) {
    throw new Error('the preflight lane installs nothing')
  }
  for (const target of options.installs) {
    // A host alias goes to ssh as an argument: no leading dash, no odd characters.
    if (target !== 'self' && !/^[A-Za-z0-9._@][A-Za-z0-9._@-]*$/.test(target)) {
      throw new Error(`Bad install target: ${String(target)}`)
    }
  }
  if (!Number.isFinite(options.retryMinutes) || options.retryMinutes < 0) {
    throw new Error('--retry-minutes must be a number of minutes')
  }
  if (!Number.isFinite(options.followMinutes) || options.followMinutes < 0) {
    throw new Error('--follow-minutes must be a number of minutes')
  }
  if (!Number.isFinite(options.pollSeconds) || options.pollSeconds < 1) {
    throw new Error('--poll-seconds must be at least 1')
  }
  if (
    options.agentWaitMinutes !== null &&
    !(Number.isInteger(options.agentWaitMinutes) && options.agentWaitMinutes >= 0)
  ) {
    throw new Error('--agent-wait-minutes must be a whole number of minutes')
  }
  return options
}

/** The `orca servers install-wait` arguments for a target; null when the lane does not wait there. */
export function installWaitArgs(target, agentWaitMinutes) {
  if (target !== 'self') {
    // orca-server installs on another host over ssh; that host's server is not reachable here.
    return null
  }
  const args = ['servers', 'install-wait', '--source', 'dev-lane', '--json']
  return agentWaitMinutes === null ? args : [...args, '--wait', String(agentWaitMinutes)]
}

/**
 * What a finished `orca servers install-wait` means for the install: go, or wait for a later pass.
 * `run` is spawnSync's result. Only an answer that the turns are still running holds the install;
 * no CLI, no server, or a server without the command leaves it as it was before BAD-1211.
 */
export function installWaitVerdict(run) {
  if (run.error) {
    return {
      go: true,
      note: `could not run the orca CLI (${run.error.code ?? run.error.message}); installing without waiting`
    }
  }
  let reply = null
  try {
    reply = JSON.parse(run.stdout ?? '')
  } catch {
    reply = null
  }
  const list = (value) =>
    (Array.isArray(value) ? value : [])
      .map((chat) => `${chat.workspace || '-'} ${chat.sessionId} (${chat.activity})`)
      .join(', ')
  // BAD-1261: chats chat survive carries over do not hold the install; say so in the log.
  const kept = reply?.kept ? `; ${reply.kept} working chats survive the restart` : ''
  if (reply?.outcome === 'idle') {
    const passed = list(reply.passed)
    if (reply.capped && passed) {
      return {
        go: true,
        note: `installs held off ${reply.deferredMinutes} minutes, past the ${reply.capMinutes}-minute cap: going ahead with no cut chat inside a tool call; it cuts ${passed}${kept}`
      }
    }
    return {
      go: true,
      note: `no agent turn the restart would cut is running on this server${kept}`
    }
  }
  if (reply?.outcome === 'gave-up') {
    const held = reply.deferredMinutes
      ? ` (installs held off ${reply.deferredMinutes} minutes)`
      : ''
    return {
      go: false,
      note: `${reply.busy} agent turns still running after ${reply.waitMinutes} minutes${held}: ${list(reply.chats)}${kept}`
    }
  }
  // A CLI error is a JSON envelope on stdout with --json (unknown command, server unreachable).
  const said =
    (typeof reply?.error?.message === 'string' && reply.error.message) ||
    `${run.stderr ?? ''}`.trim().split('\n').pop() ||
    `exit ${run.status}`
  return {
    go: true,
    note: `the server did not answer the wait (${said}); installing without waiting`
  }
}

/** What `orca-server install` is run with for one target; null when this orca-server cannot do it. */
export function installCommand(target, sha, { supportsReleasesFlag }) {
  const url = releasesUrl(sha)
  const base = ['install', '--update-app', '--no-pair']
  if (target === 'self') {
    return { args: base, env: { ORCA_SERVER_BLACKFISH_RELEASES: url } }
  }
  // The script runs on the host over ssh and does not carry this environment there.
  return supportsReleasesFlag
    ? { args: ['install', target, '--update-app', '--no-pair', '--releases', url], env: {} }
    : null
}

/** The state after a failure or success, and whether a commit is still inside its retry wait. */
export function inRetryWait(state, sha, now, retryMinutes) {
  return (
    state.failedSha === sha &&
    typeof state.failedAt === 'number' &&
    now - state.failedAt < retryMinutes * 60_000
  )
}

export function readState(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

function writeState(file, state) {
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`)
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Takes a lock file of the lane, or returns false when a live pass holds it. */
export function takeLock(dir, pid = process.pid, name = 'lock') {
  const file = join(dir, `${name}.pid`)
  if (existsSync(file)) {
    const held = Number(readFileSync(file, 'utf8'))
    if (Number.isInteger(held) && held !== pid && pidAlive(held)) {
      return false
    }
  }
  writeFileSync(file, `${pid}\n`)
  return true
}

/** Lets go of a lock only if this process still owns it. */
export function releaseLock(dir, pid = process.pid, name = 'lock') {
  const file = join(dir, `${name}.pid`)
  if (existsSync(file) && Number(readFileSync(file, 'utf8')) === pid) {
    rmSync(file, { force: true })
  }
}

/** Reads the state again and changes it, so two passes touching different steps do not overwrite each other. */
function updateState(file, change) {
  const state = readState(file)
  change(state)
  writeState(file, state)
  return state
}

/**
 * One pass. `deps` is what touches the world: fetchMain() -> sha, hasAsset(sha) -> bool,
 * build(sha) (builds and publishes), install(target, sha), now(), log(line), phase(name),
 * phaseSummary(), and for a preflight half report(sha, state, what) and repairStatus(sha).
 * Returns { sha, built, installed, failed }.
 */
export function runPass(options, deps) {
  mkdirSync(options.stateDir, { recursive: true })
  const result = { sha: null, built: false, installed: [], failed: [] }
  if (!takeLock(options.stateDir)) {
    deps.log('another pass is running; nothing to do')
    return result
  }
  const stateFile = join(options.stateDir, `${options.role}.json`)
  try {
    buildStep(options, deps, stateFile, result)
  } finally {
    releaseLock(options.stateDir)
  }
  installStep(options, deps, stateFile, result)
  if (result.sha) {
    deps.log(`pass phases: ${deps.phaseSummary()}`)
  }
  return result
}

function failure(deps, stateFile, result, sha, what, error) {
  deps.log(`${what} failed: ${error instanceof Error ? error.message : String(error)}`)
  result.failed.push(what)
  updateState(stateFile, (state) => {
    state.failedSha = sha
    state.failedAt = deps.now()
  })
}

function buildStep(options, deps, stateFile, result) {
  deps.phase('fetch')
  const sha = deps.fetchMain()
  result.sha = sha
  const state = readState(stateFile)
  const pending = options.installs.filter((target) => state.installed?.[target] !== sha)
  if (state.builtSha === sha && pending.length === 0) {
    deps.log(`${devTag(sha)} is built and installed; nothing to do`)
    deps.repairStatus?.(sha)
    result.sha = null
    return
  }
  if (inRetryWait(state, sha, deps.now(), options.retryMinutes)) {
    deps.log(`${devTag(sha)} failed recently; trying again after ${options.retryMinutes} minutes`)
    deps.repairStatus?.(sha)
    result.sha = null
    return
  }
  if (state.builtSha === sha) {
    return
  }
  deps.phase('build and publish')
  try {
    if (deps.hasAsset(sha)) {
      deps.log(`${devTag(sha)} already has the ${options.role} files; not building`)
      deps.report?.(sha, 'success', 'built earlier')
    } else {
      deps.report?.(sha, 'pending', 'building')
      deps.build(sha)
      result.built = true
      deps.report?.(sha, 'success', 'built and checked')
    }
    updateState(stateFile, (current) => {
      current.builtSha = sha
      if (current.failedSha === sha) {
        delete current.failedSha
        delete current.failedAt
      }
    })
  } catch (error) {
    deps.report?.(sha, 'failure', 'the build failed')
    failure(deps, stateFile, result, sha, `build of ${devTag(sha)}`, error)
  }
}

function installStep(options, deps, stateFile, result) {
  const sha = result.sha
  if (!sha || result.failed.length > 0) {
    return
  }
  const state = readState(stateFile)
  const pending = options.installs.filter((target) => state.installed?.[target] !== sha)
  if (state.builtSha !== sha || pending.length === 0) {
    return
  }
  if (!takeLock(options.stateDir, process.pid, 'install-lock')) {
    deps.log(`an install is running; ${devTag(sha)} waits for the next pass`)
    return
  }
  try {
    for (const target of pending) {
      deps.phase(`install on ${target}`)
      try {
        deps.waitForAgents?.(target)
        deps.install(target, sha)
        updateState(stateFile, (current) => {
          current.installed = { ...current.installed, [target]: sha }
        })
        result.installed.push(target)
      } catch (error) {
        failure(deps, stateFile, result, sha, `install of ${devTag(sha)} on ${target}`, error)
      }
    }
    if (result.failed.length === 0) {
      updateState(stateFile, (current) => {
        if (current.failedSha === sha) {
          delete current.failedSha
          delete current.failedAt
        }
      })
    }
  } finally {
    releaseLock(options.stateDir, process.pid, 'install-lock')
  }
}

/**
 * runPass, then (with --follow-minutes) a pass the moment the remote's main moves, until it has
 * stayed put for that long. deps also has remoteHead() -> sha (no fetch) and sleep(ms).
 */
export function runLane(options, deps) {
  let result = runPass(options, deps)
  let seen = result.sha
  let deadline = deps.now() + options.followMinutes * 60_000
  while (options.followMinutes > 0 && deps.now() < deadline) {
    deps.sleep(options.pollSeconds * 1000)
    const head = deps.remoteHead()
    if (head && head !== seen) {
      seen = head
      const next = runPass(options, deps)
      result = {
        sha: next.sha ?? result.sha,
        built: result.built || next.built,
        installed: [...result.installed, ...next.installed],
        failed: [...result.failed, ...next.failed]
      }
      deadline = deps.now() + options.followMinutes * 60_000
    }
  }
  return result
}

/** The lane's log as the dev-lane-run wrapper writes it, with ~ for the home folder (a status is public). */
export function laneLogHint(stateDir, role, home = homedir()) {
  const file = join(stateDir, `${role}.log`)
  return file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file
}

/** The status reporter of a lane, or null: only the mac lane reports from here (see the header). */
function statusReporter(options, timer) {
  if (!options.status || options.role !== 'mac') {
    return null
  }
  const slug = process.env.BLACKFISH_PREFLIGHT_REPO || DEFAULT_STATUS_REPO
  const log = laneLogHint(options.stateDir, options.role)
  return (sha, state, what) => {
    try {
      const description = state === 'failure' ? `${what} (log ${log})` : what
      reportRole({
        slug,
        sha,
        role: PREFLIGHT_ROLE.mac,
        state,
        description,
        roles: preflightRoles()
      })
    } catch (error) {
      // A status that cannot be set never fails the build.
      timer.log(
        `could not set the commit status: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

/** BAD-2390: the combined status repair of a lane that is a preflight half, or undefined. */
function statusRepairer(options, timer) {
  if (!options.status || !PREFLIGHT_ROLE[options.role]) {
    return undefined
  }
  const slug = process.env.BLACKFISH_PREFLIGHT_REPO || DEFAULT_STATUS_REPO
  let account = null
  return (sha) => {
    try {
      account ??= preflightAccount()
      const repaired = repairCombined({ slug, sha, roles: preflightRoles(), account })
      if (repaired) {
        timer.log(
          `${PREFLIGHT_CONTEXT} was ${repaired.from} and did not match its roles; set to ${repaired.to}`
        )
      }
    } catch (error) {
      // The next pass tries again.
      timer.log(
        `could not check the combined status: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

function orcaServerPath(env) {
  return env.ORCA_SERVER ?? join(env.HOME ?? homedir(), 'scripts/orca-server')
}

function realDeps(options) {
  const git = (...args) =>
    execFileSync('git', ['-C', options.repo, ...args], { encoding: 'utf8' }).trim()
  const orcaServer = orcaServerPath(process.env)
  const supportsReleasesFlag = () => {
    const help = spawnSync(orcaServer, ['help'], { encoding: 'utf8' })
    return /--releases\b/.test(`${help.stdout}${help.stderr}`)
  }
  const timer = createPhaseTimer({ prefix: '[dev-lane]' })
  if (options.role === 'preflight') {
    return preflightDeps(options, git, timer)
  }
  return {
    report: statusReporter(options, timer) ?? undefined,
    repairStatus: statusRepairer(options, timer),
    now: () => Date.now(),
    log: (line) => timer.log(line),
    phase: (name) => timer.start(name),
    phaseSummary: () => timer.summary(),
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    remoteHead: () => {
      const out = git('ls-remote', options.remote, 'refs/heads/main')
      return /^[0-9a-f]{40}/.exec(out)?.[0] ?? null
    },
    fetchMain: () => {
      git('fetch', '--quiet', options.remote, 'main')
      return git('rev-parse', `${options.remote}/main`)
    },
    hasAsset: (sha) => {
      try {
        const names = execFileSync(
          'gh',
          [
            'release',
            'view',
            devTag(sha),
            '-R',
            DEV_RELEASE_REPO,
            '--json',
            'assets',
            '--jq',
            '.assets[].name'
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
        ).split('\n')
        return names.includes(roleAsset(options.role, options.arch))
      } catch {
        // No release for the commit yet: nothing is built.
        return false
      }
    },
    build: (sha) => {
      // The script and the repo's dependencies are the commit's own: the checkout moves to it.
      git('checkout', '--quiet', '--detach', sha)
      const args = ['config/scripts/fork/dev-build.mjs', options.role, '--sha', sha, '--publish']
      if (options.role === 'server') {
        args.push('--arch', options.arch)
      }
      execFileSync('node', args, { cwd: options.repo, stdio: 'inherit' })
    },
    waitForAgents: (target) => {
      const args = installWaitArgs(target, options.agentWaitMinutes)
      if (!args) {
        return
      }
      timer.log(`asking this machine's server to finish its agent turns before the install`)
      const verdict = installWaitVerdict(
        spawnSync(process.env.ORCA_CLI || 'orca', args, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          // The server's own wait is the cap; this only stops a CLI that never returns.
          timeout: ((options.agentWaitMinutes ?? 24 * 60) + 5) * 60_000
        })
      )
      timer.log(verdict.note)
      if (!verdict.go) {
        throw new Error(verdict.note)
      }
    },
    install: (target, sha) => {
      const command = installCommand(target, sha, { supportsReleasesFlag: supportsReleasesFlag() })
      if (!command) {
        throw new Error('this orca-server has no --releases option for a remote host; update it')
      }
      execFileSync(orcaServer, command.args, {
        stdio: 'inherit',
        env: { ...process.env, ...command.env }
      })
    }
  }
}

/** The Linux preflight lane: no release asset and no install; "built" means its linux status is success. */
function preflightDeps(options, git, timer) {
  const slug = process.env.BLACKFISH_PREFLIGHT_REPO || DEFAULT_STATUS_REPO
  return {
    repairStatus: statusRepairer(options, timer),
    now: () => Date.now(),
    log: (line) => timer.log(line),
    phase: (name) => timer.start(name),
    phaseSummary: () => timer.summary(),
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    remoteHead: () => {
      const out = git('ls-remote', options.remote, 'refs/heads/main')
      return /^[0-9a-f]{40}/.exec(out)?.[0] ?? null
    },
    fetchMain: () => {
      git('fetch', '--quiet', options.remote, 'main')
      return git('rev-parse', `${options.remote}/main`)
    },
    hasAsset: (sha) => {
      try {
        return rolePassed({ slug, sha, role: PREFLIGHT_ROLE.preflight })
      } catch {
        return false
      }
    },
    build: (sha) => {
      // The commit's own preflight script, as the build lanes run the commit's own dev-build.mjs.
      git('checkout', '--quiet', '--detach', sha)
      const args = [
        'config/scripts/fork/release-preflight.mjs',
        'run',
        'linux',
        '--sha',
        sha,
        '--repo',
        options.repo,
        '--state-dir',
        options.stateDir
      ]
      if (options.status) {
        args.push('--report')
      }
      execFileSync(process.execPath, args, { cwd: options.repo, stdio: 'inherit' })
    },
    install: () => {
      throw new Error('the preflight lane installs nothing')
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = runLane(options, realDeps(options))
    process.exitCode = result.failed.length > 0 ? 1 : 0
  } catch (error) {
    console.error(`[dev-lane] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
