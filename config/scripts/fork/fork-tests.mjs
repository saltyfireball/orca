// BAD-1333: which tests fork-sync's Fork tests step runs, found by what they are, not where they live.
// A fork test is a unit test file that names a fork card (BAD-123, or an older SLRM-123), sits in a
// folder named `fork`, or is named `*.fork.test.*`. The step runs FORK_TEST_FOLDERS plus the files
// in fork-test-extras.txt; `check` fails while a fork test is in neither, so an upstream merge cannot
// break a fork behaviour that the sync never tests.
// BAD-1482: the phone's tests (mobile/, its own vitest) are fork tests by the same marks. The Mobile
// fork tests step runs MOBILE_FORK_TEST_FOLDERS plus the extras under mobile/, from mobile/.
//
//   node config/scripts/fork/fork-tests.mjs check         exits 1 naming each fork test no step runs
//   node config/scripts/fork/fork-tests.mjs list          the Fork tests step's vitest filters
//   node config/scripts/fork/fork-tests.mjs list-mobile   the Mobile fork tests step's filters,
//                                                         relative to mobile/
// BAD-1682: fork-test-records.txt lists the test files known to fail on some hosts or to flake.
// `check` also fails on a record whose file is gone or whose line it cannot read, and names each
// recorded file no step runs; `needs` fails when this host lacks the git a recorded file the Fork
// tests step runs needs.
//
//   node config/scripts/fork/fork-tests.mjs needs         exits 1 naming each unmet need
// BAD-1726: the host records whose need is a host condition (HOST_LANE_NEEDS) run in the Fork host
// tests job on a macOS runner, which has a display, the macOS file rules and a fine mtime. `check`
// now fails on a recorded file no step or lane runs (a new need word, or a flaky file left out of
// the extras), instead of only printing it.
//
//   node config/scripts/fork/fork-tests.mjs list-host     the Fork host tests job's vitest filters
// BAD-2087: real Electron on macOS needs a GUI login, which the owner's release runners' user has not
// (mac-gui-session.cjs), so list-host leaves the display files out there and says so. The Fork display
// tests job runs them on every run, on Linux under xvfb.
//
//   node config/scripts/fork/fork-tests.mjs list-host-display   the Fork display tests job's filters
// BAD-1887: the Blackfish Cloud Workers (cloud/apps/blackfish-*, cloud/packages/blackfish-*) sit in
// the cloud/ pnpm workspace with their own vitest, run in local workerd. The Blackfish Cloud tests
// step runs the `test` script of every @blackfish-cloud/* package; `check` fails on a blackfish-*
// package named otherwise (the step would skip it), or with no test script or no test file.
//
//   node config/scripts/fork/fork-tests.mjs list-cloud    the Blackfish packages, relative to cloud/
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { UNIT_EXCLUDE, UNIT_INCLUDE } from '../ci/unit-selection/dependency-graph/ci-unit-files.mjs'
import { macGuiSessionMissing } from './mac-gui-session.cjs'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
export const EXTRAS_FILE = 'config/scripts/fork/fork-test-extras.txt'
export const RECORDS_FILE = 'config/scripts/fork/fork-test-records.txt'

/** Folders the fork owns whole; vitest runs every test under each. */
export const FORK_TEST_FOLDERS = [
  'src/shared/fork/',
  'src/main/fork/',
  'src/main/updater/',
  'src/cli/fork/',
  'src/renderer/src/fork/',
  'src/renderer/src/components/native-chat/fork/',
  'config/scripts/fork/'
]

/** The phone's project: its own package, vitest config and runner. */
export const MOBILE_DIR = 'mobile/'

/** Mobile folders the fork owns whole; mobile's vitest runs every test under each. */
export const MOBILE_FORK_TEST_FOLDERS = ['mobile/src/fork/', 'mobile/src/components/fork/']

/** mobile/vitest.config.ts's test.include, relative to mobile/. */
export const MOBILE_UNIT_INCLUDE = ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.ts']

/** The test files mobile's vitest collects, as repo-relative paths. */
export function discoverMobileUnitFiles(root = REPO_ROOT) {
  const mobileRoot = path.join(root, MOBILE_DIR)
  if (!existsSync(mobileRoot)) {
    return []
  }
  return globSync(MOBILE_UNIT_INCLUDE, { cwd: mobileRoot, exclude: ['**/node_modules/**'] })
    .map((file) => `${MOBILE_DIR}${file.replaceAll('\\', '/')}`)
    .sort()
}

/** The cloud workspace; the fork's Workers are its blackfish-* packages. */
export const CLOUD_DIR = 'cloud/'
const CLOUD_FORK_PACKAGE = /^blackfish-[a-z0-9-]+$/
/** The step runs `pnpm --dir cloud --filter "@blackfish-cloud/*" test`. */
export const CLOUD_FORK_SCOPE = '@blackfish-cloud/'

/** The fork's cloud packages, relative to cloud/ (apps/blackfish-x, packages/blackfish-y). */
export function cloudForkPackages(root = REPO_ROOT) {
  return ['apps', 'packages']
    .flatMap((group) => {
      const dir = path.join(root, CLOUD_DIR, group)
      return existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && CLOUD_FORK_PACKAGE.test(entry.name))
            .map((entry) => `${group}/${entry.name}`)
        : []
    })
    .sort()
}

/** Cloud packages the Blackfish Cloud tests step would run nothing for. */
export function checkCloudPackages(root = REPO_ROOT) {
  const problems = []
  for (const pkg of cloudForkPackages(root)) {
    const dir = path.join(root, CLOUD_DIR, pkg)
    const manifest = path.join(dir, 'package.json')
    const pkgJson = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : null
    const scripts = pkgJson?.scripts
    if (!String(pkgJson?.name).startsWith(CLOUD_FORK_SCOPE)) {
      problems.push(
        `${CLOUD_DIR}${pkg}: a Blackfish cloud package not named ${CLOUD_FORK_SCOPE}*, which the Blackfish Cloud tests step runs`
      )
    } else if (typeof scripts?.test !== 'string') {
      problems.push(`${CLOUD_DIR}${pkg}: a Blackfish cloud package with no test script`)
    } else if (globSync('test/**/*.test.ts', { cwd: dir }).length === 0) {
      problems.push(`${CLOUD_DIR}${pkg}: a Blackfish cloud package with no test/**/*.test.ts`)
    }
  }
  return problems
}

const CARD_KEY = /\b(?:BAD|SLRM)-\d+\b/
const FORK_FOLDER = /(?:^|\/)fork\//
const FORK_NAME = /\.fork\.test\.[cm]?[jt]sx?$/

/** Why a test file is a fork test, or null when it is not one. */
export function forkTestMarker(file, text) {
  if (FORK_NAME.test(file)) {
    return 'fork test name'
  }
  if (FORK_FOLDER.test(file)) {
    return 'fork folder'
  }
  return text.match(CARD_KEY)?.[0] ?? null
}

/** The extras list: one repo-relative path per line; `#` starts a comment. */
export function parseExtras(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean)
}

const inFolders = (file, folders) => folders.some((folder) => file.startsWith(folder))

const RECORD_KINDS = new Set(['host', 'flaky'])

/**
 * The records list: `path | host or flaky | what it needs | why` per line; `#` starts a comment.
 * A line it cannot read comes back as `{ line, problem }` in `bad`.
 */
export function parseRecords(text) {
  const records = []
  const bad = []
  for (const line of text.split('\n')) {
    const body = line.trim()
    if (!body || body.startsWith('#')) {
      continue
    }
    const [file, kind, needs, why] = body.split('|').map((part) => part.trim())
    if (!file || !needs || !why) {
      bad.push({ line: body, problem: 'needs four fields: path | host or flaky | needs | why' })
    } else if (!RECORD_KINDS.has(kind)) {
      bad.push({ line: body, problem: `kind is ${kind}, not host or flaky` })
    } else {
      records.push({ file, kind, needs, why })
    }
  }
  return { records, bad }
}

/** Recorded files no step runs, and records naming a file that is gone. */
export function checkRecords({ records, runs, exists }) {
  return {
    unrun: records.filter(({ file }) => !runs(file)),
    goneRecords: records.filter(({ file }) => !exists(file)).map(({ file }) => file)
  }
}

/**
 * Host conditions the Fork host tests job (a Mac) meets: the file moves follow the macOS rules, APFS
 * keeps nanosecond mtimes, and Electron opens windows when its user has a GUI session (the Fork
 * display tests job covers those files on Linux either way).
 */
export const HOST_LANE_NEEDS = ['display', 'macos-or-windows', 'fine-mtime']

/** The host records the Fork host tests job runs: those whose need is one HOST_LANE_NEEDS names. */
export function hostLaneRecords(records) {
  return records.filter(({ kind, needs }) => kind === 'host' && HOST_LANE_NEEDS.includes(needs))
}

const GIT_NEED = /^git>=(\d+)\.(\d+)$/

/** Each recorded file the step runs whose `git>=X.Y` need this host's git (`major.minor`) misses. */
export function unmetNeeds({ records, runs, gitVersion }) {
  const [major, minor] = gitVersion
  return records.filter(({ file, needs }) => {
    const need = GIT_NEED.exec(needs)
    if (!need || !runs(file)) {
      return false
    }
    const [wantMajor, wantMinor] = [Number(need[1]), Number(need[2])]
    return major < wantMajor || (major === wantMajor && minor < wantMinor)
  })
}

function hostGitVersion() {
  const text = execFileSync('git', ['--version'], { encoding: 'utf8' })
  const match = /(\d+)\.(\d+)/.exec(text)
  if (!match) {
    throw new Error(`cannot read a version from: ${text}`)
  }
  return [Number(match[1]), Number(match[2])]
}

/**
 * What is wrong with the step's list: fork tests it misses, extras that are gone, and extras a
 * folder already runs. `read` returns a file's text; `exists` says whether an extra is still there.
 */
export function checkForkTests({ testFiles, folders, extras, read, exists }) {
  const listed = new Set(extras)
  const missing = []
  for (const file of testFiles) {
    if (inFolders(file, folders) || listed.has(file)) {
      continue
    }
    const marker = forkTestMarker(file, read(file))
    if (marker) {
      missing.push({ file, marker })
    }
  }
  return {
    missing,
    gone: extras.filter((file) => !exists(file)),
    redundant: extras.filter((file) => inFolders(file, folders))
  }
}

function readExtras(root) {
  return parseExtras(readFileSync(path.join(root, EXTRAS_FILE), 'utf8'))
}

const isMobile = (file) => file.startsWith(MOBILE_DIR)

function readRecords(root) {
  const file = path.join(root, RECORDS_FILE)
  return existsSync(file) ? parseRecords(readFileSync(file, 'utf8')) : { records: [], bad: [] }
}

/** Whether a Fork sync step (Fork tests or Mobile fork tests) runs the file. */
function runByStep(root) {
  const extras = new Set(readExtras(root))
  const folders = [...FORK_TEST_FOLDERS, ...MOBILE_FORK_TEST_FOLDERS]
  return (file) => inFolders(file, folders) || extras.has(file)
}

/** Whether a Fork sync step or the Fork host tests job runs the file. */
function runByStepOrLane(root, records) {
  const byStep = runByStep(root)
  const lane = new Set(hostLaneRecords(records).map(({ file }) => file))
  return (file) => byStep(file) || lane.has(file)
}

function hostLaneFiles(root, wanted) {
  const byStep = runByStep(root)
  return hostLaneRecords(readRecords(root).records)
    .filter(({ file, needs }) => wanted(needs) && !byStep(file))
    .map(({ file }) => file)
}

/** The Fork host tests job's filters: the host-lane records the Fork tests step does not run. */
export function hostLaneFilters(root = REPO_ROOT, { display = true } = {}) {
  return hostLaneFiles(root, (needs) => display || needs !== 'display')
}

/** The Fork display tests job's filters: the host-lane records that open a window. */
export function displayLaneFilters(root = REPO_ROOT) {
  return hostLaneFiles(root, (needs) => needs === 'display')
}

/** The Fork tests step's filters (the root vitest): everything but mobile/. */
export function forkTestFilters(root = REPO_ROOT) {
  return [...FORK_TEST_FOLDERS, ...readExtras(root).filter((file) => !isMobile(file))]
}

/** The Mobile fork tests step's filters, relative to mobile/ where mobile's vitest runs. */
function discoverUnitFiles(root) {
  return globSync(UNIT_INCLUDE, { cwd: root, exclude: UNIT_EXCLUDE })
    .map((file) => file.replaceAll('\\', '/'))
    .sort()
}

export function mobileForkTestFilters(root = REPO_ROOT) {
  return [...MOBILE_FORK_TEST_FOLDERS, ...readExtras(root).filter(isMobile)].map((file) =>
    file.slice(MOBILE_DIR.length)
  )
}

export function checkRepo(root = REPO_ROOT) {
  const exists = (file) => existsSync(path.join(root, file))
  const { records, bad } = readRecords(root)
  return {
    ...checkForkTests({
      testFiles: [...discoverUnitFiles(root), ...discoverMobileUnitFiles(root)],
      folders: [...FORK_TEST_FOLDERS, ...MOBILE_FORK_TEST_FOLDERS],
      extras: readExtras(root),
      read: (file) => readFileSync(path.join(root, file), 'utf8'),
      exists
    }),
    ...checkRecords({ records, runs: runByStepOrLane(root, records), exists }),
    badRecords: bad
  }
}

function needsMain(root = REPO_ROOT) {
  const { records } = readRecords(root)
  const gitVersion = hostGitVersion()
  const unmet = unmetNeeds({ records, runs: runByStep(root), gitVersion })
  for (const { file, needs, why } of unmet) {
    process.stderr.write(
      `${file}: needs ${needs}, this host has git ${gitVersion.join('.')} (${why})\n`
    )
  }
  if (unmet.length > 0) {
    return 1
  }
  process.stdout.write('fork tests: this host meets the needs of every recorded file a step runs\n')
  return 0
}

/** The CLI; `root` is the checkout it reads and `noDisplay` the host's reason (tests pass their own). */
export function main(command, root = REPO_ROOT, noDisplay = macGuiSessionMissing) {
  if (command === 'list') {
    process.stdout.write(`${forkTestFilters(root).join('\n')}\n`)
    return 0
  }
  if (command === 'list-mobile') {
    process.stdout.write(`${mobileForkTestFilters(root).join('\n')}\n`)
    return 0
  }
  if (command === 'list-host') {
    const reason = process.platform === 'darwin' ? noDisplay() : null
    if (reason) {
      process.stderr.write(
        `fork host tests: ${reason}, so the Fork display tests job alone runs: ${displayLaneFilters(root).join(', ')}\n`
      )
    }
    process.stdout.write(`${hostLaneFilters(root, { display: !reason }).join('\n')}\n`)
    return 0
  }
  if (command === 'list-host-display') {
    process.stdout.write(`${displayLaneFilters(root).join('\n')}\n`)
    return 0
  }
  if (command === 'list-cloud') {
    process.stdout.write(`${cloudForkPackages(root).join('\n')}\n`)
    return 0
  }
  if (command === 'needs') {
    return needsMain(root)
  }
  if (command !== 'check') {
    process.stderr.write(
      'usage: fork-tests.mjs check|list|list-mobile|list-host|list-host-display|list-cloud|needs\n'
    )
    return 2
  }
  const { missing, gone, redundant, unrun, goneRecords, badRecords } = checkRepo(root)
  const problems = [
    ...missing.map(
      ({ file, marker }) =>
        `${file}: a fork test (${marker}) no Fork tests step runs; add it to ${EXTRAS_FILE}`
    ),
    ...gone.map(
      (file) => `${file}: listed in ${EXTRAS_FILE} but not there; remove or fix the path`
    ),
    ...redundant.map(
      (file) => `${file}: listed in ${EXTRAS_FILE} but a fork folder runs it already`
    ),
    ...goneRecords.map(
      (file) => `${file}: recorded in ${RECORDS_FILE} but not there; remove or fix the path`
    ),
    ...badRecords.map(({ line, problem }) => `${RECORDS_FILE}: ${problem}: ${line}`),
    ...unrun.map(
      ({ file, kind, needs }) =>
        `${file}: recorded in ${RECORDS_FILE} (${kind}, needs ${needs}) but run by no Fork sync step or lane; list it in ${EXTRAS_FILE}, or give it a need the Fork host tests job meets (${HOST_LANE_NEEDS.join(', ')})`
    ),
    ...checkCloudPackages(root)
  ]
  if (problems.length > 0) {
    process.stderr.write(`${problems.join('\n')}\n`)
    return 1
  }
  process.stdout.write(`fork tests: every fork test is in a Fork tests step\n`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv[2])
}
