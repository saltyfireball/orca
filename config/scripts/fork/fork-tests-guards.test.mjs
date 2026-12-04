// BAD-1231, BAD-1333: fork-sync's Fork tests step runs every fork test, wherever it lives. The
// Antigravity internal-API guard (BAD-836) sat in src/main/antigravity, which the step did not name,
// so it broke on an upstream merge and the sync stayed green; 51 more tests naming a fork card sat
// outside the step. The step now runs the fork folders plus fork-test-extras.txt, and its check
// fails while a fork test is in neither.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EXTRAS_FILE,
  FORK_TEST_FOLDERS,
  checkForkTests,
  checkRepo,
  forkTestFilters,
  forkTestMarker,
  parseExtras
} from './fork-tests.mjs'

const root = path.resolve(import.meta.dirname, '..', '..', '..')

/** Fork tests outside the folders that the step must run: the cases that went unseen. */
const GUARDS = [
  'src/main/antigravity/antigravity-own-client-identity.test.ts',
  'src/main/runtime/orchestration/workers/turn-stops/chat-worker-exit-reporting.test.ts',
  'src/shared/remote-runtime/host-updates/remote-server-install-waiting.test.ts'
]

function forkTestsStep() {
  const workflow = readFileSync(path.join(root, '.github/workflows/fork-sync.yml'), 'utf8')
  const start = workflow.indexOf('- name: Fork tests')
  if (start === -1) {
    throw new Error('fork-sync.yml has no Fork tests step')
  }
  const next = workflow.indexOf('- name:', start + 1)
  return workflow.slice(start, next === -1 ? undefined : next)
}

describe('fork-sync Fork tests step', () => {
  it('runs the check, then pnpm test over the generated filters', () => {
    const step = forkTestsStep()
    const check = step.indexOf('node config/scripts/fork/fork-tests.mjs check')
    const list = step.indexOf('filters=$(node config/scripts/fork/fork-tests.mjs list)')
    const run = step.indexOf('pnpm test $filters')
    expect(check).toBeGreaterThan(0)
    expect(list).toBeGreaterThan(check)
    expect(run).toBeGreaterThan(list)
  })

  // A run that merged nothing (the merge landed by hand after a conflict) still runs the step when
  // no Fork tests run passed on main's commit, or when dispatched with fork_tests.
  it('runs on a commit no Fork tests run has passed on, and records the commit once it passes', () => {
    const workflow = readFileSync(path.join(root, '.github/workflows/fork-sync.yml'), 'utf8')
    expect(workflow).toMatch(/\n {6}fork_tests:\n(?: {8}.*\n)*? {8}type: boolean\n/)
    expect(workflow).toContain("FORCE: ${{ inputs.fork_tests && 'true' || 'false' }}")
    expect(workflow).toContain('run: bash config/scripts/fork/fork-sync.sh tests-due')
    const step = forkTestsStep()
    expect(step).toContain("|| steps.due.outputs.due == 'true'")
    expect(step).toContain('echo "sha=$(git rev-parse HEAD)" >>"$GITHUB_OUTPUT"')
    expect(workflow).toContain('name: fork-tests-passed-${{ steps.fork-tests.outputs.sha }}')
  })

  it.each(GUARDS)('runs %s', (file) => {
    expect(forkTestFilters(root).some((filter) => file.startsWith(filter))).toBe(true)
  })

  it('misses no fork test in this checkout, and lists no extra that is gone or redundant', () => {
    expect(checkRepo(root)).toEqual({ missing: [], gone: [], redundant: [] })
  })
})

describe('forkTestMarker', () => {
  it('knows a fork test by its card, its folder or its name', () => {
    expect(forkTestMarker('src/main/a/a.test.ts', '// Fork (BAD-12): ...')).toBe('BAD-12')
    expect(forkTestMarker('src/main/a/a.test.ts', '// SLRM-2269 snooze')).toBe('SLRM-2269')
    expect(forkTestMarker('src/main/x/fork/a.test.ts', '')).toBe('fork folder')
    expect(forkTestMarker('src/main/a/a.fork.test.tsx', '')).toBe('fork test name')
  })

  it('leaves an upstream test alone', () => {
    expect(forkTestMarker('src/main/a/a.test.ts', "it('works', () => {})")).toBeNull()
    expect(forkTestMarker('src/main/forked/a.test.ts', 'BADGE-1 xBAD-2')).toBeNull()
  })
})

describe('checkForkTests', () => {
  const texts = {
    'src/main/fork/inside.test.ts': '// BAD-1',
    'src/main/thing/outside.test.ts': '// Fork (BAD-2): the case',
    'src/main/thing/listed.test.ts': '// BAD-3',
    'src/main/thing/upstream.test.ts': "it('upstream', () => {})"
  }
  const run = (extras) =>
    checkForkTests({
      testFiles: Object.keys(texts),
      folders: ['src/main/fork/'],
      extras,
      read: (file) => texts[file],
      exists: (file) => file in texts
    })

  it('fails on a fork test outside the folders that the extras do not list', () => {
    expect(run(['src/main/thing/listed.test.ts']).missing).toEqual([
      { file: 'src/main/thing/outside.test.ts', marker: 'BAD-2' }
    ])
  })

  it('passes once it is listed, and names extras that are gone or already in a folder', () => {
    expect(
      run([
        'src/main/thing/listed.test.ts',
        'src/main/thing/outside.test.ts',
        'src/main/thing/deleted.test.ts',
        'src/main/fork/inside.test.ts'
      ])
    ).toEqual({
      missing: [],
      gone: ['src/main/thing/deleted.test.ts'],
      redundant: ['src/main/fork/inside.test.ts']
    })
  })
})

describe('checkRepo on a fixture checkout', () => {
  const made = []
  afterEach(() => {
    for (const dir of made.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function fixture(files) {
    const dir = mkdtempSync(path.join(tmpdir(), 'fork-tests-'))
    made.push(dir)
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), text)
    }
    return dir
  }

  it('finds a fork test outside the folders by reading the files vitest would run', () => {
    const dir = fixture({
      [EXTRAS_FILE]: '# none yet\n',
      'src/main/fork/inside.test.ts': '// BAD-1\n',
      'src/main/elsewhere/outside.test.ts': '// Fork (BAD-2): a fork case\n',
      'src/main/elsewhere/upstream.test.ts': "it('upstream', () => {})\n"
    })
    expect(checkRepo(dir).missing).toEqual([
      { file: 'src/main/elsewhere/outside.test.ts', marker: 'BAD-2' }
    ])
    writeFileSync(path.join(dir, EXTRAS_FILE), 'src/main/elsewhere/outside.test.ts\n')
    expect(checkRepo(dir)).toEqual({ missing: [], gone: [], redundant: [] })
  })
})

describe('the extras list', () => {
  it('reads one path per line and drops comments', () => {
    expect(parseExtras('# head\n\na/b.test.ts # why\n  c.test.ts\n')).toEqual([
      'a/b.test.ts',
      'c.test.ts'
    ])
  })

  it('keeps folder filters ending in a slash, so a sibling folder is not swept in', () => {
    expect(FORK_TEST_FOLDERS.every((folder) => folder.endsWith('/'))).toBe(true)
  })
})
