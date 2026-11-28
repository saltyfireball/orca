#!/usr/bin/env node
// Dev build lane trigger (BAD-905, FORK.md "Dev build lane"): one pass of "is there a new commit on
// the fork's main that this machine has not built and installed". A timer on the build host runs
// it every few minutes; each pass costs one `git fetch` when nothing is new.
//
//   node config/scripts/fork/dev-lane.mjs mac|server --repo DIR [--install TARGET]... [options]
//
//   --repo DIR        a checkout of the fork that belongs to the lane (it is detached to the
//                     commit being built, so nothing else may live in it)
//   --install TARGET  `self` installs on this machine, any other name is an `orca-server` host
//                     alias; repeatable. Without --install the build is published only.
//   --state-dir DIR   default ~/.local/state/blackfish-dev-lane
//   --arch ARCH       server only: x64 or arm64 (default the machine's)
//   --remote NAME     the git remote of the fork (default fork)
//   --retry-minutes N wait before trying a commit that failed again (default 30)
//
// A pass: fetch; take the commit the remote's main is at; build and publish it unless its dev
// release already has this role's files (a rerun after a failed install does not rebuild); install
// on each target that is not on it yet. Each step is recorded in the state file only when it
// succeeded, so a failure is retried after --retry-minutes and a newer commit replaces it at once.
// One pass at a time: a second run while one is going exits at once. Builds queue behind other
// builds through `gate` (dev-build.mjs).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEV_RELEASE_REPO, devTag } from './dev-build.mjs'

export const DEFAULT_RETRY_MINUTES = 30
const ROLES = ['mac', 'server']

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
    retryMinutes: DEFAULT_RETRY_MINUTES
  }
  const handlers = {
    '--repo': (v) => (options.repo = resolve(v)),
    '--install': (v) => options.installs.push(v),
    '--state-dir': (v) => (options.stateDir = resolve(v)),
    '--arch': (v) => (options.arch = v),
    '--remote': (v) => (options.remote = v),
    '--retry-minutes': (v) => (options.retryMinutes = Number(v))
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
  for (const target of options.installs) {
    // A host alias goes to ssh as an argument: no leading dash, no odd characters.
    if (target !== 'self' && !/^[A-Za-z0-9._@][A-Za-z0-9._@-]*$/.test(target)) {
      throw new Error(`Bad install target: ${target}`)
    }
  }
  if (!Number.isFinite(options.retryMinutes) || options.retryMinutes < 0) {
    throw new Error('--retry-minutes must be a number of minutes')
  }
  return options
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

/** Takes the pass lock, or returns false when a live pass holds it. */
export function takeLock(dir, pid = process.pid) {
  const file = join(dir, 'lock.pid')
  if (existsSync(file)) {
    const held = Number(readFileSync(file, 'utf8'))
    if (Number.isInteger(held) && held !== pid && pidAlive(held)) {
      return false
    }
  }
  writeFileSync(file, `${pid}\n`)
  return true
}

/**
 * One pass. `deps` is what touches the world: fetchMain() -> sha, hasAsset(sha) -> bool,
 * build(sha), install(target, sha), now(), log(line). Returns { sha, built, installed, failed }.
 */
export function runPass(options, deps) {
  mkdirSync(options.stateDir, { recursive: true })
  if (!takeLock(options.stateDir)) {
    deps.log('another pass is running; nothing to do')
    return { sha: null, built: false, installed: [], failed: [] }
  }
  const stateFile = join(options.stateDir, `${options.role}.json`)
  const result = { sha: null, built: false, installed: [], failed: [] }
  try {
    const sha = deps.fetchMain()
    result.sha = sha
    const state = readState(stateFile)
    const pending = options.installs.filter((target) => state.installed?.[target] !== sha)
    const needsBuild = state.builtSha !== sha
    if (!needsBuild && pending.length === 0) {
      deps.log(`${devTag(sha)} is built and installed; nothing to do`)
      return result
    }
    if (inRetryWait(state, sha, deps.now(), options.retryMinutes)) {
      deps.log(`${devTag(sha)} failed recently; trying again after ${options.retryMinutes} minutes`)
      return result
    }
    const fail = (what, error) => {
      deps.log(`${what} failed: ${error instanceof Error ? error.message : String(error)}`)
      result.failed.push(what)
      state.failedSha = sha
      state.failedAt = deps.now()
    }
    if (needsBuild) {
      try {
        if (deps.hasAsset(sha)) {
          deps.log(`${devTag(sha)} already has the ${options.role} files; not building`)
        } else {
          deps.build(sha)
          result.built = true
        }
        state.builtSha = sha
      } catch (error) {
        fail(`build of ${devTag(sha)}`, error)
      }
    }
    if (state.builtSha === sha) {
      state.installed = state.installed ?? {}
      for (const target of pending) {
        try {
          deps.install(target, sha)
          state.installed[target] = sha
          result.installed.push(target)
        } catch (error) {
          fail(`install of ${devTag(sha)} on ${target}`, error)
        }
      }
    }
    if (result.failed.length === 0) {
      delete state.failedSha
      delete state.failedAt
    }
    writeState(stateFile, state)
    return result
  } finally {
    rmSync(join(options.stateDir, 'lock.pid'), { force: true })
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
  return {
    now: () => Date.now(),
    log: (line) => console.log(`[dev-lane] ${line}`),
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

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = runPass(options, realDeps(options))
    process.exitCode = result.failed.length > 0 ? 1 : 0
  } catch (error) {
    console.error(`[dev-lane] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
