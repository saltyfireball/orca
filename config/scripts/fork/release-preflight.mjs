#!/usr/bin/env node
// BAD-1981 Release preflight (FORK.md "Release preflight"): the checks a Fork sync release runs, on
// our own Linux machine, within minutes of a landing, so a release is dispatched only for a commit
// that passed them. Run from a checkout of the fork (the dev lane's `preflight` role keeps one at the
// commit it checks).
//
//   node config/scripts/fork/release-preflight.mjs run linux --sha SHA [--state-dir DIR] [--report]
//   node config/scripts/fork/release-preflight.mjs builder-files
//
// `run linux` checks SHA in three clean worktrees at once, as the release's jobs do on their runners:
//
//   sync    the steps of fork-sync.yml's sync job from "Install dependencies" to "Main build (chunk
//           budgets)", read from the commit's own workflow file and run as written (typecheck,
//           fork tests, cloud tests, mobile typecheck and fork tests, the main build)
//   server  dev-build.mjs server (the Linux server tarball: mobile web, orcad template, pack, smoke)
//           then the release's platform-independent checks: the Windows addon download guards,
//           builder files tracked by git, the Windows signing mode, the template's server bundles
//           load, and build:cli plus the main bundle with every built module loading
//           (verify-built-modules-load, which build-mac and build-windows run)
//   phone   BAD-1996 (phone-checks.mjs): the iOS bundle exported to Hermes bytecode and scanned for
//           built-ins the phone's engine lacks, the phone's tests on that engine's profile, the
//           desktop's chat, item and agent surfaces with 100 KB pasted text, and the phone build on
//           TestFlight drawing this commit's host data (its own worktree, work/testflight)
//
// Each worktree is cleaned down to dev-build.mjs CLEAN_KEEP (installed packages and compiler caches),
// so an ignored or untracked file cannot hide a file the commit lacks.
// The test steps run with more vitest workers than a hosted runner's two when the machine has the
// cores (preflightWorkers); nothing else in a step's text changes. Every step runs with a
// GitHub runner's PATH (runner-path.mjs: no rg, fd and the like; BLACKFISH_PREFLIGHT_TOOLS, a
// colon list of folders, puts tools the runners have newer, such as git, in front of the system's),
// CI=true, TZ=UTC and an empty global git config; the sync steps also with our own Linux runner's
// account (asRunnerAccount). The sync steps and the phone lane's test steps also get an
// empty temporary HOME and a read-only view of the real one (preflight-home.mjs).
// Logs: STATE/logs/<sha12>-linux.log (summary) and -sync.log, -server.log, -phone.log.
// With --report the result is set as the commit status blackfish/preflight/linux
// (preflight-status.mjs), pending at the start. Exits 1 when a step failed.
//
// `builder-files` fails when a file of the repository the fork's electron-builder config names
// (icons, entitlements, launch scripts) is missing or untracked: a gitignored icon passes a local
// build and fails every runner (BAD-1950).
import { execFileSync, spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { cleanCheckoutArgs, devCloudDomainEnv } from './dev-build.mjs'
import { devCompanyEnv } from './dev-build-company.mjs'
import {
  DEFAULT_STATUS_REPO,
  preflightRoles,
  reportRole,
  shortDescription
} from './preflight-status.mjs'
import {
  accountHome,
  emptyHomeEnv,
  makeEmptyHome,
  presentToolDirs,
  readOnlyHomeCommand,
  requireReadOnlyHome
} from './preflight-home.mjs'
import { packageManagerPnpm, runnerPath, writeRunnerShims } from './runner-path.mjs'

export const SYNC_FIRST_STEP = 'Install dependencies'
export const SYNC_LAST_STEP = 'Main build (chunk budgets)'
const WORKFLOW = '.github/workflows/fork-sync.yml'
const ROLE = 'linux'

export function defaultStateDir(env = process.env) {
  return join(env.HOME ?? homedir(), '.local/state/blackfish-preflight')
}

/** A path under the home folder written as ~/..., so a status names no user. */
export function homeRelative(path, home = homedir()) {
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path
}

/**
 * Env values the preflight gives itself where a step's env holds a workflow expression it cannot
 * evaluate (BAD-1978's FORK_TEST_WORKERS picks the runner's vitest workers).
 */
export function suppliedEnv(workers) {
  return { FORK_TEST_WORKERS: String(workers) }
}

function stepEnv(step, name, supplied) {
  return Object.fromEntries(
    Object.entries(step.env ?? {}).map(([key, value]) => {
      if (!String(value).includes('${{')) {
        return [key, String(value)]
      }
      if (!Object.hasOwn(supplied, key)) {
        throw new Error(
          `fork-sync step "${name}" sets ${key} from a workflow expression the preflight cannot evaluate; update ${import.meta.filename}`
        )
      }
      return [key, supplied[key]]
    })
  )
}

function stepOf(step, name, root, supplied) {
  if (typeof step.run !== 'string') {
    throw new Error(
      `fork-sync step "${name}" has no run: the preflight cannot run it; update ${import.meta.filename}`
    )
  }
  const fields = JSON.stringify([step.run, step['working-directory'] ?? ''])
  if (fields.includes('${{')) {
    throw new Error(
      `fork-sync step "${name}" uses a workflow expression the preflight cannot evaluate; update ${import.meta.filename}`
    )
  }
  if (step.shell && step.shell !== 'bash') {
    throw new Error(`fork-sync step "${name}" runs in ${step.shell}, not bash`)
  }
  return {
    name,
    run: step.run,
    cwd: step['working-directory'] ? join(root, step['working-directory']) : root,
    env: stepEnv(step, name, supplied)
  }
}

/**
 * The sync job's check steps, in order, from the parsed workflow. A local composite action
 * (./.github/actions/x) is opened with readAction and its steps run in its place. Anything the
 * preflight cannot run the same way (another action, an expression it does not supply, another
 * shell) is an error,
 * so a change to the job fails the preflight by name instead of skipping a check.
 */
export function syncCheckSteps(workflow, readAction, root = '.', supplied = {}) {
  const steps = workflow?.jobs?.sync?.steps ?? []
  const first = steps.findIndex((step) => step.name === SYNC_FIRST_STEP)
  const last = steps.findIndex((step) => step.name === SYNC_LAST_STEP)
  if (first === -1 || last < first) {
    throw new Error(
      `fork-sync's sync job no longer runs "${SYNC_FIRST_STEP}" ... "${SYNC_LAST_STEP}"; update ${import.meta.filename}`
    )
  }
  return steps.slice(first, last + 1).flatMap((step) => {
    const name = step.name ?? step.uses
    if (!step.uses) {
      return [stepOf(step, name, root, supplied)]
    }
    if (!step.uses.startsWith('./')) {
      throw new Error(`fork-sync step "${name}" uses ${step.uses}, which the preflight cannot run`)
    }
    const action = readAction(step.uses)
    if (action?.runs?.using !== 'composite') {
      throw new Error(`${step.uses} is not a composite action`)
    }
    return action.runs.steps.map((inner) =>
      stepOf(inner, `${name}: ${inner.name ?? inner.run}`, root, supplied)
    )
  })
}

/**
 * vitest workers for the test steps: the workflow's --maxWorkers=2 suits a hosted runner's four
 * cores, and on a bigger machine the same files take most of the preflight's time. Only the
 * number changes. BLACKFISH_PREFLIGHT_MAX_WORKERS sets it; the default is a quarter of the CPUs, at least 2.
 */
export function preflightWorkers(env = process.env, cpus = availableParallelism()) {
  const named = Number(env.BLACKFISH_PREFLIGHT_MAX_WORKERS)
  return Number.isInteger(named) && named > 0 ? named : Math.max(2, Math.floor(cpus / 4))
}

export function withWorkers(run, workers) {
  return run.replace(/--maxWorkers=\d+/g, `--maxWorkers=${workers}`)
}

/** The release's own platform-independent checks the server worktree runs after dev-build's server build. */
export const SERVER_CHECKS = [
  {
    name: 'Check the Windows addon download guards',
    run: 'node config/scripts/fork/fork-download-guards.mjs orcad-template-fork'
  },
  // This script's own copy, so a commit from before the check has it too.
  { name: 'Builder files are tracked', run: `node '${import.meta.filename}' builder-files` },
  { name: 'Windows signing mode', run: 'node config/scripts/fork/windows-fork-build.cjs mode' },
  {
    name: 'Check the server bundles load',
    run: 'node config/scripts/fork/verify-built-modules-load.mjs --orcad-template out/orcad-template'
  },
  { name: 'Build the CLI', run: 'pnpm run build:cli' },
  {
    name: 'Main bundle',
    env: { ORCA_ELECTRON_VITE_TARGET: 'main' },
    run: 'node config/scripts/desktop-build/execution/run-electron-vite-build.mjs --config config/electron-vite-target.config.cts --ignoreConfigWarning'
  },
  // The main bundle has replaced what the CLI build left in out/main, as in `pnpm build:desktop`.
  { name: 'Check the CLI runs', run: 'pnpm run verify:built-skills-cli' },
  {
    name: 'Check the built bundles',
    run: 'node config/scripts/fork/verify-built-modules-load.mjs\nnode config/scripts/fork/cloud-domain-built.mjs out/main'
  }
]

/**
 * BAD-1996: the phone lane's checks, run in its own clean worktree. A shipped phone build crashed on
 * every launch on a built-in its engine lacks, and the desktop on a long pasted value, with every
 * test passing; these run the phone's code as the phone does and the shipped phone build against
 * this commit's host data. `testflightDir` keeps the TestFlight build's worktree between runs.
 */
export function phoneChecks(testflightDir) {
  return [
    { name: 'Install dependencies', run: 'pnpm install --frozen-lockfile' },
    { name: 'Install mobile dependencies', run: 'pnpm --dir mobile install --frozen-lockfile' },
    {
      name: 'Phone engine (Hermes export, bundle scan, phone tests on its engine)',
      emptyHome: true,
      run: 'node config/scripts/fork/phone-checks.mjs engine'
    },
    // The clean removes src/packages/*/dist, and an install with nothing to change builds none.
    { name: 'Workspace packages', run: 'pnpm run build:packages' },
    {
      name: 'Desktop surfaces with long pasted text',
      run: 'node config/scripts/fork/phone-checks.mjs desktop'
    },
    {
      name: "TestFlight build with this commit's host data",
      emptyHome: true,
      run: `node config/scripts/fork/phone-checks.mjs testflight --work '${testflightDir}'`
    }
  ]
}

/** Workflow-level and job env with literal values; the secrets' values come from cloudEnv. */
export function literalEnv(...maps) {
  const out = {}
  for (const map of maps) {
    for (const [key, value] of Object.entries(map ?? {})) {
      if (!String(value).includes('${{')) {
        out[key] = String(value)
      }
    }
  }
  return out
}

/**
 * BAD-2132: a sync step as our own Linux runner's account runs it: umask 077 and no $SHELL, since its
 * login shell is nologin (linux-runner/; runner-path.mjs's tmux stub does the rest). The sync job may
 * run there; the server package and its smoke always run on GitHub's runners.
 */
export function asRunnerAccount(step) {
  return { ...step, run: `umask 077\n${step.run}`, env: { ...step.env, SHELL: undefined } }
}

/** BAD-2347: a step in the empty home `home` ({ env, command }, see preflight-home.mjs). */
export function inEmptyHome(step, home) {
  return { ...step, env: { ...step.env, ...home.env }, command: home.command }
}

/** The env every step starts from: a runner's, not the user's session. */
export function runnerEnv({ home, user, path, gitConfig, extra = {} }) {
  return {
    HOME: home,
    USER: user,
    LOGNAME: user,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TZ: 'UTC',
    TERM: 'dumb',
    SHELL: '/bin/bash',
    PATH: path,
    CI: 'true',
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    ...extra
  }
}

/** Repository paths in the builder config (resources/...), without globs, sorted. */
export function builderRepoPaths(config) {
  const found = new Set()
  const walk = (value) => {
    if (typeof value === 'string') {
      if (value.startsWith('resources/') && !/[*?{[!]/.test(value)) {
        found.add(value.replace(/\/+$/, ''))
      }
    } else if (Array.isArray(value)) {
      value.forEach(walk)
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(walk)
    }
  }
  walk(config)
  return [...found].sort()
}

/** One line per path that is missing or that git does not track. */
export function builderFileProblems(paths, { exists, tracked }) {
  return paths.flatMap((path) => {
    if (!exists(path)) {
      return [`${path}: missing`]
    }
    return tracked(path)
      ? []
      : [`${path}: not tracked by git (an ignore rule?), so no runner has it`]
  })
}

function builderFiles(root) {
  const requireFromRoot = createRequire(join(root, 'package.json'))
  const config = requireFromRoot('./config/scripts/fork/electron-builder.fork.config.cjs')
  const problems = builderFileProblems(builderRepoPaths(config), {
    exists: (path) => existsSync(join(root, path)),
    tracked: (path) =>
      execFileSync('git', ['-C', root, 'ls-files', '--', path], { encoding: 'utf8' }).trim() !== ''
  })
  for (const problem of problems) {
    console.error(`::error::builder file ${problem}`)
  }
  console.log(`builder files: ${problems.length} problem(s)`)
  return problems.length === 0
}

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
}

/** A worktree of `repo` at `sha`, cleaned down to CLEAN_KEEP (made on first use, reused after). */
function prepareWorktree(repo, dir, sha) {
  git(repo, 'worktree', 'prune')
  if (existsSync(join(dir, '.git'))) {
    git(dir, 'checkout', '--quiet', '--force', '--detach', sha)
  } else {
    mkdirSync(dirname(dir), { recursive: true })
    git(repo, 'worktree', 'add', '--quiet', '--detach', dir, sha)
  }
  git(dir, ...cleanCheckoutArgs())
}

function clock(ms) {
  const seconds = Math.round(ms / 1000)
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m${seconds % 60}s` : `${seconds}s`
}

/**
 * Runs one shell step (bash -eo pipefail, as a workflow's `shell: bash`) with its output in fd,
 * behind step.command when it has one.
 */
export function runShell(step, env, fd) {
  return new Promise((resolveStep) => {
    writeSync(fd, `\n=== ${new Date().toISOString()} ${step.name}\n$ ${step.run}\n`)
    const shell = ['bash', '--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run]
    const [program, ...args] = [...(step.command ?? []), ...shell]
    const child = spawn(program, args, {
      cwd: step.cwd,
      env: { ...env, ...step.env },
      stdio: ['ignore', fd, fd]
    })
    child.on('error', (error) => {
      writeSync(fd, `${error.message}\n`)
      resolveStep(1)
    })
    child.on('close', (code, signal) => resolveStep(code ?? (signal ? 1 : 0)))
  })
}

/** Runs a lane's steps one after another; stops at the first failure. */
async function runLane(lane, steps, env, logFile, log) {
  const fd = openSync(logFile, 'w')
  const timings = []
  try {
    for (const step of typeof steps === 'function' ? await steps(fd) : steps) {
      const started = Date.now()
      const code = await runShell(step, env, fd)
      const took = Date.now() - started
      timings.push(`${step.name} ${clock(took)}`)
      log(
        `${lane}: ${step.name} ${code === 0 ? 'passed' : `FAILED (exit ${code})`} in ${clock(took)}`
      )
      if (code !== 0) {
        return { lane, ok: false, failed: step.name, timings }
      }
    }
    return { lane, ok: true, failed: null, timings }
  } catch (error) {
    log(`${lane}: ${error instanceof Error ? error.message : String(error)}`)
    return {
      lane,
      ok: false,
      failed: error instanceof Error ? error.message : String(error),
      timings
    }
  } finally {
    closeSync(fd)
  }
}

export function parseArgs(argv, env = process.env) {
  const [command, ...rest] = argv
  if (command === 'builder-files') {
    return { command }
  }
  if (command !== 'run' || rest[0] !== ROLE) {
    throw new Error(
      `Usage: release-preflight.mjs run ${ROLE} --sha SHA [--state-dir DIR] [--report] | builder-files`
    )
  }
  const options = {
    command,
    repo: process.cwd(),
    sha: null,
    stateDir: defaultStateDir(env),
    report: false,
    slug: env.BLACKFISH_PREFLIGHT_REPO || DEFAULT_STATUS_REPO
  }
  const args = rest.slice(1)
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    const value = () => {
      index += 1
      if (args[index] === undefined) {
        throw new Error(`${arg} needs a value`)
      }
      return args[index]
    }
    if (arg === '--sha') {
      options.sha = value()
    } else if (arg === '--state-dir') {
      options.stateDir = resolve(value())
    } else if (arg === '--repo') {
      options.repo = resolve(value())
    } else if (arg === '--report') {
      options.report = true
    } else {
      throw new Error(`Unknown argument "${arg}"`)
    }
  }
  if (!options.sha) {
    throw new Error('--sha is required')
  }
  return options
}

async function runLinux(options) {
  const sha = git(options.repo, 'rev-parse', `${options.sha}^{commit}`)
  const short = sha.slice(0, 12)
  const logDir = join(options.stateDir, 'logs')
  const work = join(options.stateDir, 'work')
  mkdirSync(logDir, { recursive: true })
  const summaryFile = join(logDir, `${short}-${ROLE}.log`)
  writeFileSync(summaryFile, '')
  const log = (line) => {
    const stamped = `[preflight] ${new Date().toISOString().slice(11, 19)} ${line}`
    console.log(stamped)
    writeFileSync(summaryFile, `${stamped}\n`, { flag: 'a' })
  }
  const report = (state, description) => {
    if (!options.report) {
      return
    }
    try {
      reportRole({
        slug: options.slug,
        sha,
        role: ROLE,
        state,
        description,
        roles: preflightRoles()
      })
    } catch (error) {
      log(
        `could not set the commit status: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  const started = Date.now()
  log(`checking ${sha} (log ${summaryFile})`)
  report('pending', `running (log ${homeRelative(summaryFile)})`)

  // The secrets' values a release has, read with this machine's tools before the PATH is narrowed.
  const cloudEnv = { ...devCloudDomainEnv(), ...devCompanyEnv() }
  log(`Blackfish domain ${cloudEnv.BLACKFISH_CLOUD_DOMAIN ? 'present' : 'missing'}`)
  const packageJson = JSON.parse(git(options.repo, 'show', `${sha}:package.json`))
  const nodeDir = dirname(process.execPath)
  const home = process.env.HOME ?? homedir()
  const shimDir = writeRunnerShims(join(options.stateDir, 'runner-path'), {
    pnpm: { npx: join(nodeDir, 'npx'), version: packageManagerPnpm(packageJson) },
    tmux: existsSync('/usr/bin/tmux') ? '/usr/bin/tmux' : null
  })
  const gitConfig = join(options.stateDir, 'empty.gitconfig')
  writeFileSync(gitConfig, '')
  const workflowEnv = { ORCA_FORK_STABLY_CLOUD_DEFAULT: 'on' }
  if (cloudEnv.BLACKFISH_CLOUD_DOMAIN) {
    workflowEnv.ORCA_FORK_CLOUD_PROVIDER_DEFAULT = 'blackfish'
  }
  const baseEnv = runnerEnv({
    home,
    user: process.env.USER ?? 'runner',
    path: runnerPath({
      shimDir,
      nodeDir,
      toolDirs: (process.env.BLACKFISH_PREFLIGHT_TOOLS ?? '').split(':').filter(Boolean),
      cargoDir: join(home, '.cargo/bin')
    }),
    gitConfig,
    extra: { ...workflowEnv, ...cloudEnv }
  })

  const syncDir = join(work, 'sync')
  const serverDir = join(work, 'server')
  const phoneDir = join(work, 'phone')
  const runnerTemp = join(work, 'runner-temp')
  mkdirSync(runnerTemp, { recursive: true })
  const ghFiles = {
    GITHUB_WORKSPACE: syncDir,
    RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: join(runnerTemp, 'output'),
    GITHUB_ENV: join(runnerTemp, 'env'),
    GITHUB_STEP_SUMMARY: join(runnerTemp, 'summary')
  }

  const toolDirs = presentToolDirs(home)
  const writable = [
    options.stateDir,
    git(options.repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'),
    ...Object.values(toolDirs)
  ]
  const command =
    process.platform === 'linux' ? readOnlyHomeCommand(accountHome(), writable) : undefined
  // One for each lane: the lanes run at once, and a runner's jobs share no home.
  const emptyHomes = []
  const laneHome = () => {
    if (command) {
      requireReadOnlyHome(command)
    }
    const dir = makeEmptyHome()
    emptyHomes.push(dir)
    return { env: emptyHomeEnv(dir, toolDirs), command }
  }

  const syncSteps = async (fd) => {
    const testHome = laneHome()
    log('sync: checkout')
    prepareWorktree(options.repo, syncDir, sha)
    const bootstrap = {
      name: SYNC_FIRST_STEP,
      run: 'pnpm install --frozen-lockfile',
      cwd: syncDir,
      env: {}
    }
    const code = await runShell(bootstrap, { ...baseEnv, ...ghFiles }, fd)
    if (code !== 0) {
      throw new Error(`${SYNC_FIRST_STEP} failed (exit ${code})`)
    }
    const YAML = createRequire(join(syncDir, 'package.json'))('yaml')
    const parse = (file) => YAML.parse(readFileSync(join(syncDir, file), 'utf8'))
    const workflow = parse(WORKFLOW)
    const jobEnv = { ...literalEnv(workflow.env, workflow.jobs?.sync?.env), ...cloudEnv }
    const workers = preflightWorkers()
    log(`sync: vitest steps run with --maxWorkers=${workers}`)
    const steps = syncCheckSteps(
      workflow,
      (uses) => parse(join(uses, 'action.yml')),
      syncDir,
      suppliedEnv(workers)
    ).map((step) => ({
      ...step,
      run: withWorkers(step.run, workers),
      env: { ...jobEnv, ...step.env }
    }))
    // The install above is the job's first step when it reads the same.
    return (steps[0].run.trim() === bootstrap.run ? steps.slice(1) : steps).map((step) =>
      asRunnerAccount(inEmptyHome(step, testHome))
    )
  }
  const serverSteps = async () => {
    log('server: dev-build.mjs server (checkout, install, template, pack, smoke)')
    return [
      {
        name: 'Linux server package and smoke (dev-build.mjs server)',
        run: `node config/scripts/fork/dev-build.mjs server --sha ${sha} --work-dir '${serverDir}' --arch ${process.arch === 'arm64' ? 'arm64' : 'x64'}`,
        cwd: options.repo,
        env: { DEV_BUILD_NO_GATE: '1' }
      },
      ...SERVER_CHECKS.map((check) => ({ ...check, cwd: serverDir, env: check.env ?? {} }))
    ]
  }

  const phoneSteps = async () => {
    const testHome = laneHome()
    log('phone: checkout')
    prepareWorktree(options.repo, phoneDir, sha)
    const env = { BLACKFISH_PREFLIGHT_MAX_WORKERS: String(preflightWorkers()) }
    return phoneChecks(join(work, 'testflight')).map(({ emptyHome, ...check }) => {
      const step = { ...check, cwd: phoneDir, env }
      return emptyHome ? inEmptyHome(step, testHome) : step
    })
  }

  // The lanes run at once, as the release's jobs do on their own runners.
  const results = await Promise.all([
    runLane('sync', syncSteps, { ...baseEnv, ...ghFiles }, join(logDir, `${short}-sync.log`), log),
    runLane('server', serverSteps, baseEnv, join(logDir, `${short}-server.log`), log),
    runLane('phone', phoneSteps, baseEnv, join(logDir, `${short}-phone.log`), log)
  ]).finally(() => {
    for (const dir of emptyHomes) {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const took = clock(Date.now() - started)
  for (const result of results) {
    log(
      `${result.lane} ${result.ok ? 'passed' : `failed at ${result.failed}`}: ${result.timings.join(', ')}`
    )
  }
  const failed = results.filter((result) => !result.ok)
  if (failed.length === 0) {
    log(`passed in ${took}`)
    report('success', `passed in ${took}`)
    return true
  }
  const what = failed.map((result) => `${result.lane}: ${result.failed}`).join('; ')
  log(`FAILED in ${took}: ${what}`)
  report(
    'failure',
    shortDescription(
      `${what} (log ${homeRelative(join(logDir, `${short}-${failed[0].lane}.log`))})`
    )
  )
  return false
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.command === 'builder-files') {
      process.exitCode = builderFiles(process.cwd()) ? 0 : 1
    } else {
      process.exitCode = (await runLinux(options)) ? 0 : 1
    }
  } catch (error) {
    console.error(`[preflight] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
