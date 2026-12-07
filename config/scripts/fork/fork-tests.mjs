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
import { existsSync, globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { discoverUnitFiles } from '../ci/unit-selection/dependency-graph/ci-unit-files.mjs'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
export const EXTRAS_FILE = 'config/scripts/fork/fork-test-extras.txt'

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

/** The Fork tests step's filters (the root vitest): everything but mobile/. */
export function forkTestFilters(root = REPO_ROOT) {
  return [...FORK_TEST_FOLDERS, ...readExtras(root).filter((file) => !isMobile(file))]
}

/** The Mobile fork tests step's filters, relative to mobile/ where mobile's vitest runs. */
export function mobileForkTestFilters(root = REPO_ROOT) {
  return [...MOBILE_FORK_TEST_FOLDERS, ...readExtras(root).filter(isMobile)].map((file) =>
    file.slice(MOBILE_DIR.length)
  )
}

export function checkRepo(root = REPO_ROOT) {
  return checkForkTests({
    testFiles: [...discoverUnitFiles(root), ...discoverMobileUnitFiles(root)],
    folders: [...FORK_TEST_FOLDERS, ...MOBILE_FORK_TEST_FOLDERS],
    extras: readExtras(root),
    read: (file) => readFileSync(path.join(root, file), 'utf8'),
    exists: (file) => existsSync(path.join(root, file))
  })
}

function main(command) {
  if (command === 'list') {
    process.stdout.write(`${forkTestFilters().join('\n')}\n`)
    return 0
  }
  if (command === 'list-mobile') {
    process.stdout.write(`${mobileForkTestFilters().join('\n')}\n`)
    return 0
  }
  if (command !== 'check') {
    process.stderr.write('usage: fork-tests.mjs check|list|list-mobile\n')
    return 2
  }
  const { missing, gone, redundant } = checkRepo()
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
    )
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
