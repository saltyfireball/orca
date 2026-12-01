// BAD-1333: which tests fork-sync's Fork tests step runs, found by what they are, not where they live.
// A fork test is a unit test file that names a fork card (BAD-123, or an older SLRM-123), sits in a
// folder named `fork`, or is named `*.fork.test.*`. The step runs FORK_TEST_FOLDERS plus the files
// in fork-test-extras.txt; `check` fails while a fork test is in neither, so an upstream merge cannot
// break a fork behaviour that the sync never tests.
//
//   node config/scripts/fork/fork-tests.mjs check   exits 1 naming each fork test the step misses
//   node config/scripts/fork/fork-tests.mjs list    prints the step's vitest filters, one per line
import { existsSync, readFileSync } from 'node:fs'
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

export function forkTestFilters(root = REPO_ROOT) {
  return [...FORK_TEST_FOLDERS, ...readExtras(root)]
}

export function checkRepo(root = REPO_ROOT) {
  return checkForkTests({
    testFiles: discoverUnitFiles(root),
    folders: FORK_TEST_FOLDERS,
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
  if (command !== 'check') {
    process.stderr.write('usage: fork-tests.mjs check|list\n')
    return 2
  }
  const { missing, gone, redundant } = checkRepo()
  const problems = [
    ...missing.map(
      ({ file, marker }) =>
        `${file}: a fork test (${marker}) the Fork tests step does not run; add it to ${EXTRAS_FILE}`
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
  process.stdout.write(`fork tests: every fork test is in the Fork tests step\n`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv[2])
}
