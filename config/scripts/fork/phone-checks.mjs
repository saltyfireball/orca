#!/usr/bin/env node
// BAD-1996: the release preflight's phone and long-text checks (FORK.md "Release preflight", phone
// lane). TestFlight 0.0.78 crashed on every launch (BAD-1993: Array.prototype.toSorted, which the
// phone's JavaScript engine lacks, called once an agent's title named Orca) and the desktop stopped
// drawing chats on a 60 KB pasted log (BAD-1994), and every test passed both times. Run from the root
// of a checkout whose root and mobile/ packages are installed:
//
//   node config/scripts/fork/phone-checks.mjs engine [--out DIR]
//     The iOS bundle exported as the iOS build does (Hermes bytecode, with its source map), the
//     bundle's calls to built-ins the phone lacks (phone-engine-scan.mjs), then the phone's fork tests
//     and its Home, agents, bots and i18n tests and the host data harness on the phone engine profile
//     (mobile/vitest.phone-compat.config.ts), with this commit's host data.
//   node config/scripts/fork/phone-checks.mjs testflight --work DIR [--out DIR]
//     The phone build on TestFlight (mobile/scripts/fork/testflight-build.json) drawn from this
//     commit's host data: its commit checked out in DIR (a worktree kept between runs), its packages
//     installed, and the harness run in it on the phone engine profile (its own copy, or this
//     commit's when that build predates it). Fails when any screen throws.
//   node config/scripts/fork/phone-checks.mjs desktop
//     The desktop's chat, item and agent surfaces with 100 KB pasted text and the product names in
//     titles, in headless Chromium (component fixtures); fails on any render or console error.
//
// DIR defaults to .cache/phone-checks. Exits 1 when a check failed.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { cleanCheckoutArgs } from './dev-build.mjs'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
export const TESTFLIGHT_RECORD = 'mobile/scripts/fork/testflight-build.json'
export const HARNESS_DIR = 'mobile/src/fork/phone-compat'
export const HARNESS_CONFIG = 'mobile/vitest.phone-compat.config.ts'
export const DESKTOP_FIXTURES = 'fork/long-text-surfaces/ForkLongTextSurfaces'
/** The phone's own surfaces run on the engine profile besides its fork tests. */
export const PROFILE_FOLDERS = ['src/agents', 'src/home', 'src/bots', 'src/i18n']

function log(line) {
  console.log(`[phone-checks] ${line}`)
}

/** A Blackfish phone build's env; set only for the export, never for a test run. */
const BLACKFISH_BUILD_ENV = [
  'EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER',
  'EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN'
]

function run(command, args, options = {}) {
  log(`$ ${[command, ...args].join(' ')}${options.cwd ? ` (in ${options.cwd})` : ''}`)
  const env = { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' }
  for (const key of BLACKFISH_BUILD_ENV) {
    delete env[key]
  }
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
    env: { ...env, ...options.env }
  })
  if (result.error) {
    throw result.error
  }
  return result.status ?? 1
}

/** The TestFlight record, or null when none is kept: `{ commit, version, build }`. */
export function readTestflightRecord(root = REPO_ROOT) {
  const file = path.join(root, TESTFLIGHT_RECORD)
  if (!existsSync(file)) {
    return null
  }
  const record = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof record.commit !== 'string' || !/^[0-9a-f]{40}$/.test(record.commit)) {
    throw new Error(`${TESTFLIGHT_RECORD} names no full commit sha`)
  }
  return record
}

/** The vitest filters of the engine profile run: the phone's fork tests and its own surfaces. */
export function profileFilters(root = REPO_ROOT) {
  const listed = execFileSync(
    process.execPath,
    [path.join(root, 'config/scripts/fork/fork-tests.mjs'), 'list-mobile'],
    { cwd: root, encoding: 'utf8' }
  )
    .split(/\s+/)
    .filter(Boolean)
  return [...new Set([...listed, ...PROFILE_FOLDERS, 'src/fork/phone-compat'])]
}

function writeHostData(out) {
  const file = path.join(out, 'host-data.json')
  const code = run(
    path.join(REPO_ROOT, 'node_modules/.bin/tsx'),
    // Workspace packages from their sources: a clean checkout has built none.
    ['--conditions=orca-source', 'config/scripts/fork/phone-host-data-write.ts', file],
    { cwd: REPO_ROOT }
  )
  if (code !== 0) {
    throw new Error('writing the host data failed')
  }
  return file
}

function exportedMap(dir) {
  const js = path.join(dir, '_expo/static/js/ios')
  const map = existsSync(js) ? readdirSync(js).find((name) => name.endsWith('.hbc.map')) : null
  if (!map) {
    throw new Error(`the iOS export wrote no Hermes bundle source map under ${js}`)
  }
  return path.join(js, map)
}

function engine(out) {
  const mobile = path.join(REPO_ROOT, 'mobile')
  const exportDir = path.join(out, 'ios-export')
  rmSync(exportDir, { recursive: true, force: true })
  // As blackfish-ios-testflight.sh builds it: a production Blackfish bundle, in Hermes bytecode.
  if (
    run(
      path.join(mobile, 'node_modules/.bin/expo'),
      ['export', '--platform', 'ios', '--source-maps', '--output-dir', exportDir],
      {
        cwd: mobile,
        env: {
          NODE_ENV: 'production',
          CI: '1',
          EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER: 'blackfish',
          EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN: process.env.BLACKFISH_CLOUD_DOMAIN || 'example.test'
        }
      }
    ) !== 0
  ) {
    log('FAILED: the iOS Hermes export')
    return false
  }
  if (
    run(process.execPath, [
      '--no-warnings',
      path.join(REPO_ROOT, 'config/scripts/fork/phone-engine-scan.mjs'),
      exportedMap(exportDir),
      '--mobile',
      mobile
    ]) !== 0
  ) {
    log('FAILED: the phone bundle calls a built-in the phone engine lacks')
    return false
  }
  const hostData = writeHostData(out)
  const workers = process.env.BLACKFISH_PREFLIGHT_MAX_WORKERS || '4'
  if (
    run(
      path.join(mobile, 'node_modules/.bin/vitest'),
      [
        'run',
        '--config',
        path.basename(HARNESS_CONFIG),
        ...profileFilters(),
        `--maxWorkers=${workers}`
      ],
      { cwd: mobile, env: { BLACKFISH_PHONE_HOST_DATA: hostData } }
    ) !== 0
  ) {
    log('FAILED: phone tests on the phone engine profile')
    return false
  }
  log('engine: passed')
  return true
}

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
}

/** A worktree of this repository at `sha` in `dir`, cleaned as the preflight's are. */
function testflightCheckout(dir, sha) {
  git(REPO_ROOT, 'worktree', 'prune')
  if (existsSync(path.join(dir, '.git'))) {
    git(dir, 'checkout', '--quiet', '--force', '--detach', sha)
  } else {
    mkdirSync(path.dirname(dir), { recursive: true })
    git(REPO_ROOT, 'worktree', 'add', '--quiet', '--detach', dir, sha)
  }
  git(dir, ...cleanCheckoutArgs())
}

/** This commit's harness into a checkout whose own tree has none. */
export function harnessFilesToCopy(checkout, root = REPO_ROOT) {
  if (existsSync(path.join(checkout, HARNESS_CONFIG))) {
    return []
  }
  return [
    HARNESS_CONFIG,
    ...readdirSync(path.join(root, HARNESS_DIR)).map((name) => `${HARNESS_DIR}/${name}`)
  ]
}

function testflight(out, work) {
  const record = readTestflightRecord()
  if (!record) {
    log(`testflight: no TestFlight build recorded in ${TESTFLIGHT_RECORD}; nothing to check`)
    return true
  }
  try {
    execFileSync('git', ['-C', REPO_ROOT, 'cat-file', '-e', `${record.commit}^{commit}`])
  } catch {
    log(`FAILED: the TestFlight commit ${record.commit} is not in this repository; fetch it`)
    return false
  }
  log(
    `testflight: ${record.version} (${record.build}) from ${record.commit.slice(0, 12)}, drawn from this commit's host data`
  )
  const hostData = writeHostData(out)
  testflightCheckout(work, record.commit)
  const copied = harnessFilesToCopy(work)
  for (const file of copied) {
    mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
    copyFileSync(path.join(REPO_ROOT, file), path.join(work, file))
  }
  log(
    copied.length > 0
      ? "testflight: that build predates the harness; using this commit's"
      : "testflight: using that build's own harness"
  )
  for (const cwd of [work, path.join(work, 'mobile')]) {
    if (run('pnpm', ['install', '--frozen-lockfile'], { cwd }) !== 0) {
      log(`FAILED: installing the TestFlight build's packages in ${cwd}`)
      return false
    }
  }
  if (
    run(
      path.join(work, 'mobile/node_modules/.bin/vitest'),
      ['run', '--config', path.basename(HARNESS_CONFIG), 'src/fork/phone-compat'],
      { cwd: path.join(work, 'mobile'), env: { BLACKFISH_PHONE_HOST_DATA: hostData } }
    ) !== 0
  ) {
    log(
      `FAILED: TestFlight ${record.version} (${record.build}) threw drawing this commit's host data`
    )
    return false
  }
  log('testflight: passed')
  return true
}

function desktop() {
  const shot = path.join(REPO_ROOT, 'config/scripts/component-fixtures/fixtures-shot.mjs')
  try {
    if (
      run(
        process.execPath,
        [shot, DESKTOP_FIXTURES, '--out', path.join(REPO_ROOT, '.cache/phone-checks/desktop')],
        {
          cwd: REPO_ROOT
        }
      ) !== 0
    ) {
      log('FAILED: a desktop surface threw or logged an error drawing long pasted text')
      return false
    }
  } finally {
    run(process.execPath, [shot, '--stop'], { cwd: REPO_ROOT })
  }
  log('desktop: passed')
  return true
}

export function parseArgs(argv) {
  const [command, ...rest] = argv
  if (!['engine', 'testflight', 'desktop'].includes(command)) {
    throw new Error('Usage: phone-checks.mjs engine|testflight|desktop [--out DIR] [--work DIR]')
  }
  const options = { command, out: path.join(REPO_ROOT, '.cache/phone-checks'), work: null }
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]
    const value = rest[index + 1]
    if ((arg === '--out' || arg === '--work') && value) {
      options[arg.slice(2)] = path.resolve(value)
      index += 1
    } else {
      throw new Error(`Unknown argument "${arg}"`)
    }
  }
  if (command === 'testflight' && !options.work) {
    throw new Error('testflight needs --work DIR (a worktree kept between runs)')
  }
  return options
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  try {
    const options = parseArgs(process.argv.slice(2))
    mkdirSync(options.out, { recursive: true })
    const ok =
      options.command === 'engine'
        ? engine(options.out)
        : options.command === 'testflight'
          ? testflight(options.out, options.work)
          : desktop()
    process.exitCode = ok ? 0 : 1
  } catch (error) {
    console.error(`[phone-checks] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
