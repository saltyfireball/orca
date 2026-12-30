// BAD-1231, BAD-1333: fork-sync's Fork tests step runs every fork test, wherever it lives. The
// Antigravity internal-API guard (BAD-836) sat in src/main/antigravity, which the step did not name,
// so it broke on an upstream merge and the sync stayed green; 51 more tests naming a fork card sat
// outside the step. The step now runs the fork folders plus fork-test-extras.txt, and its check
// fails while a fork test is in neither.
// BAD-1482: the phone's fork tests (mobile/, its own vitest) ran in no job; the Mobile fork tests
// step runs them, the check covers mobile/, and the commit counts as tested only after both steps.
// BAD-1682: the files known to fail on some hosts or to flake are listed in fork-test-records.txt,
// the checkpoint and worktree removal ones run in Fork tests, and check names the ones no step runs.
// BAD-1726: the host-only ones (real Electron, the macOS file rules, a fine mtime) were recorded but
// ran nowhere, and check only printed them. They run in the Fork host tests job on a Mac, and check
// fails on a recorded file no step or lane runs.
// BAD-2087: that job runs on the Mac build-mac picks. The owner's has no GUI session, so there the
// real Electron files are left to the Fork display tests job on Linux, never dropped by both.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EXTRAS_FILE,
  FORK_TEST_FOLDERS,
  RECORDS_FILE,
  MOBILE_FORK_TEST_FOLDERS,
  MOBILE_UNIT_INCLUDE,
  checkForkTests,
  checkCloudPackages,
  checkRepo,
  cloudForkPackages,
  discoverMobileUnitFiles,
  displayLaneFilters,
  forkTestFilters,
  forkTestMarker,
  HOST_LANE_NEEDS,
  hostLaneFilters,
  main,
  mobileForkTestFilters,
  parseExtras,
  parseRecords,
  unmetNeeds
} from './fork-tests.mjs'

const root = path.resolve(import.meta.dirname, '..', '..', '..')

/** Fork tests outside the folders that the step must run: the cases that went unseen. */
const GUARDS = [
  'src/main/antigravity/antigravity-own-client-identity.test.ts',
  'src/main/runtime/orchestration/workers/turn-stops/chat-worker-exit-reporting.test.ts',
  'src/shared/remote-runtime/host-updates/remote-server-install-waiting.test.ts'
]

/** The phone's fork tests that ran in no job before BAD-1482 (BAD-1440's copy, BAD-1444's retry line). */
const MOBILE_GUARDS = [
  'mobile/src/session/native-chat/transcript/notices/native-chat-notice-copy.fork.test.ts',
  'mobile/src/session/native-chat/input/live-rail/MobileNativeChatRunningSheet.retry.test.tsx',
  'mobile/src/fork/work-place/work-place-phone.fork.test.tsx'
]

const readWorkflow = () => readFileSync(path.join(root, '.github/workflows/fork-sync.yml'), 'utf8')

function step(name) {
  const workflow = readWorkflow()
  const start = workflow.indexOf(`- name: ${name}\n`)
  if (start === -1) {
    throw new Error(`fork-sync.yml has no ${name} step`)
  }
  const next = workflow.indexOf('- name:', start + 1)
  return workflow.slice(start, next === -1 ? undefined : next)
}

const forkTestsStep = () => step('Fork tests')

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
    expect(forkTestsStep()).toContain("|| steps.due.outputs.due == 'true'")
    const mobile = step('Mobile fork tests')
    expect(mobile).toContain("|| steps.due.outputs.due == 'true'")
    expect(mobile).toContain('id: fork-tests\n')
    expect(mobile).toContain('echo "sha=$(git rev-parse HEAD)" >>"$GITHUB_OUTPUT"')
    expect(workflow).toContain('name: fork-tests-passed-${{ steps.fork-tests.outputs.sha }}')
  })

  // A commit is recorded as tested only after every fork test ran: root first, then the phone's, then
  // the artifact. Recorded between them, a failing phone test would leave the commit marked passed.
  it('runs the phone fork tests with mobile vitest after the root ones, and records the commit last', () => {
    const workflow = readWorkflow()
    const mobile = step('Mobile fork tests')
    expect(mobile).toContain('working-directory: mobile\n')
    const list = mobile.indexOf('filters=$(node ../config/scripts/fork/fork-tests.mjs list-mobile)')
    const run = mobile.indexOf('pnpm test $filters')
    const record = mobile.indexOf('echo "sha=')
    expect(list).toBeGreaterThan(0)
    expect(run).toBeGreaterThan(list)
    expect(record).toBeGreaterThan(run)
    const order = [
      '- name: Fork tests\n',
      '- name: Install mobile dependencies\n',
      '- name: Mobile fork tests\n',
      '- name: Record the commit the fork tests passed on\n'
    ].map((name) => workflow.indexOf(name))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(workflow.match(/id: fork-tests\n/g)).toHaveLength(1)
  })

  it('collects the files mobile vitest collects', () => {
    const config = readFileSync(path.join(root, 'mobile/vitest.config.ts'), 'utf8')
    const include = config.match(/include: (\[[^\]]*\])/)?.[1]
    expect(include && JSON.parse(include.replaceAll("'", '"'))).toEqual(MOBILE_UNIT_INCLUDE)
  })

  it.each(MOBILE_GUARDS)('runs %s in the mobile step, not the root one', (file) => {
    const relative = file.slice('mobile/'.length)
    expect(discoverMobileUnitFiles(root)).toContain(file)
    expect(mobileForkTestFilters(root).some((filter) => relative.startsWith(filter))).toBe(true)
    expect(forkTestFilters(root).some((filter) => file.startsWith(filter))).toBe(false)
  })

  it.each(GUARDS)('runs %s', (file) => {
    expect(forkTestFilters(root).some((filter) => file.startsWith(filter))).toBe(true)
  })

  it('misses no fork test in this checkout, and lists no extra that is gone or redundant', () => {
    expect(checkRepo(root)).toMatchObject({ missing: [], gone: [], redundant: [] })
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

// BAD-1887: the Blackfish Cloud Workers live in the cloud/ workspace with their own vitest (workerd).
describe('fork-sync Blackfish Cloud tests step', () => {
  it("installs the cloud workspace and runs each Blackfish package's tests before the commit is recorded", () => {
    const workflow = readWorkflow()
    expect(step('Install cloud dependencies')).toContain(
      'pnpm --dir cloud install --frozen-lockfile'
    )
    const cloud = step('Blackfish Cloud tests')
    expect(cloud).toContain("|| steps.due.outputs.due == 'true'")
    expect(cloud).toContain('pnpm --dir cloud --filter "@blackfish-cloud/*" test')
    const order = [
      '- name: Install cloud dependencies\n',
      '- name: Fork tests\n',
      '- name: Blackfish Cloud tests\n',
      '- name: Mobile fork tests\n'
    ].map((name) => workflow.indexOf(name))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('lists the worker kit, and every Blackfish package in this checkout has tests', () => {
    expect(cloudForkPackages(root)).toEqual(
      expect.arrayContaining([
        'apps/blackfish-connector',
        'apps/blackfish-share',
        'packages/blackfish-worker-kit'
      ])
    )
    expect(checkCloudPackages(root)).toEqual([])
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

  it('names a Blackfish cloud package with another name, no test script or no test file', () => {
    const dir = fixture({
      [EXTRAS_FILE]: '',
      'cloud/apps/blackfish-share/package.json': '{"name":"@blackfish-cloud/share","scripts":{}}',
      'cloud/apps/blackfish-other/package.json':
        '{"name":"@orca-cloud/other","scripts":{"test":"x"}}',
      'cloud/packages/blackfish-kit/package.json':
        '{"name":"@blackfish-cloud/kit","scripts":{"test":"vitest run"}}',
      'cloud/packages/relay-contract/package.json': '{}'
    })
    expect(cloudForkPackages(dir)).toEqual([
      'apps/blackfish-other',
      'apps/blackfish-share',
      'packages/blackfish-kit'
    ])
    expect(checkCloudPackages(dir)).toEqual([
      'cloud/apps/blackfish-other: a Blackfish cloud package not named @blackfish-cloud/*, which the Blackfish Cloud tests step runs',
      'cloud/apps/blackfish-share: a Blackfish cloud package with no test script',
      'cloud/packages/blackfish-kit: a Blackfish cloud package with no test/**/*.test.ts'
    ])
    expect(main('check', dir)).toBe(1)
  })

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
    expect(checkRepo(dir)).toMatchObject({ missing: [], gone: [], redundant: [] })
  })

  it('reads the phone tests too, and sends a listed one to the mobile step', () => {
    const dir = fixture({
      [EXTRAS_FILE]: '# none yet\n',
      'mobile/src/fork/inside.test.ts': '// a phone fork folder\n',
      'mobile/src/chat/notice.fork.test.ts': "it('copy', () => {})\n",
      'mobile/src/chat/retry.test.tsx': '// Fork (BAD-4): retry line\n',
      'mobile/src/chat/upstream.test.ts': "it('upstream', () => {})\n",
      'mobile/node_modules/dep/src/x.fork.test.ts': ''
    })
    expect(checkRepo(dir).missing).toEqual([
      { file: 'mobile/src/chat/notice.fork.test.ts', marker: 'fork test name' },
      { file: 'mobile/src/chat/retry.test.tsx', marker: 'BAD-4' }
    ])
    writeFileSync(
      path.join(dir, EXTRAS_FILE),
      'mobile/src/chat/notice.fork.test.ts\nmobile/src/chat/retry.test.tsx\nmobile/src/fork/inside.test.ts\n'
    )
    expect(checkRepo(dir)).toMatchObject({
      missing: [],
      gone: [],
      redundant: ['mobile/src/fork/inside.test.ts']
    })
    expect(mobileForkTestFilters(dir)).toEqual([
      'src/fork/',
      'src/components/fork/',
      'src/chat/notice.fork.test.ts',
      'src/chat/retry.test.tsx',
      'src/fork/inside.test.ts'
    ])
    expect(forkTestFilters(dir)).toEqual(FORK_TEST_FOLDERS)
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
    expect(MOBILE_FORK_TEST_FOLDERS.every((folder) => folder.endsWith('/'))).toBe(true)
  })
})

/** The recorded tests the fork's turn checkpoints and worktree removal snapshot lean on. */
const RECORDED_IN_LANE = [
  'src/main/native-chat/checkpoints/git/git-checkpoint-safety.test.ts',
  'src/main/native-chat/checkpoints/git/git-checkpoint-core-attributes.test.ts',
  'src/main/git/worktrees/removal/worktree-removal-real-git.test.ts'
]

describe('the recorded host and flaky tests', () => {
  it('are each listed with a reason and a need, and none is gone', () => {
    const { records, bad } = parseRecords(readFileSync(path.join(root, RECORDS_FILE), 'utf8'))
    expect(bad).toEqual([])
    expect(records.length).toBeGreaterThanOrEqual(9)
    const result = checkRepo(root)
    expect(result.goneRecords).toEqual([])
    expect(result.badRecords).toEqual([])
  })

  it.each(RECORDED_IN_LANE)('the Fork tests step runs %s', (file) => {
    const { records } = parseRecords(readFileSync(path.join(root, RECORDS_FILE), 'utf8'))
    expect(records.map((record) => record.file)).toContain(file)
    expect(forkTestFilters(root)).toContain(file)
    expect(checkRepo(root).unrun.map((record) => record.file)).not.toContain(file)
  })

  it('the step checks the runner meets their needs before it runs them', () => {
    const step = forkTestsStep()
    const needs = step.indexOf('node config/scripts/fork/fork-tests.mjs needs')
    expect(needs).toBeGreaterThan(step.indexOf('node config/scripts/fork/fork-tests.mjs check'))
    expect(step.indexOf('pnpm test $filters')).toBeGreaterThan(needs)
  })

  it('reads a record line and refuses one it cannot read', () => {
    expect(
      parseRecords(
        [
          '# a comment',
          'a.test.ts | host | git>=2.48 | needs relative worktree paths',
          'b.test.ts | sometimes | none | why',
          'c.test.ts | flaky'
        ].join('\n')
      )
    ).toEqual({
      records: [
        {
          file: 'a.test.ts',
          kind: 'host',
          needs: 'git>=2.48',
          why: 'needs relative worktree paths'
        }
      ],
      bad: [
        {
          line: 'b.test.ts | sometimes | none | why',
          problem: 'kind is sometimes, not host or flaky'
        },
        {
          line: 'c.test.ts | flaky',
          problem: 'needs four fields: path | host or flaky | needs | why'
        }
      ]
    })
  })

  it('names an unmet git need only for a file a step runs', () => {
    const records = [
      { file: 'run.test.ts', kind: 'host', needs: 'git>=2.48', why: 'x' },
      { file: 'unrun.test.ts', kind: 'host', needs: 'git>=2.48', why: 'x' },
      { file: 'display.test.ts', kind: 'host', needs: 'display', why: 'x' }
    ]
    const runs = (file) => file !== 'unrun.test.ts'
    expect(unmetNeeds({ records, runs, gitVersion: [2, 43] }).map((r) => r.file)).toEqual([
      'run.test.ts'
    ])
    expect(unmetNeeds({ records, runs, gitVersion: [2, 48] })).toEqual([])
    expect(unmetNeeds({ records, runs, gitVersion: [3, 0] })).toEqual([])
  })
})

describe('checkRepo with records', () => {
  it('names a record whose file is gone, and a recorded file no step runs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fork-records-'))
    try {
      for (const [file, text] of Object.entries({
        [EXTRAS_FILE]: 'src/a/run.test.ts\n',
        [RECORDS_FILE]: [
          'src/a/run.test.ts | flaky | none | x',
          'src/a/unrun.test.ts | host | gpu | y',
          'src/a/gone.test.ts | flaky | none | z'
        ].join('\n'),
        'src/a/run.test.ts': "it('a', () => {})\n",
        'src/a/unrun.test.ts': "it('b', () => {})\n"
      })) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
        writeFileSync(path.join(dir, file), text)
      }
      const result = checkRepo(dir)
      expect(result.goneRecords).toEqual(['src/a/gone.test.ts'])
      expect(result.unrun.map((record) => record.file)).toEqual([
        'src/a/unrun.test.ts',
        'src/a/gone.test.ts'
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function job(name) {
  const workflow = readWorkflow()
  const start = workflow.indexOf(`\n  ${name}:\n`)
  if (start === -1) {
    throw new Error(`fork-sync.yml has no ${name} job`)
  }
  const next = workflow.slice(start + 1).search(/\n  [a-z][a-z0-9-]*:\n/)
  return workflow.slice(start, next === -1 ? undefined : start + 1 + next)
}

describe('the Fork host tests job', () => {
  it('runs list-host with the repo vitest on the release Mac, on the commit the Fork tests step passed', () => {
    const workflow = readWorkflow()
    expect(workflow).toContain('fork_tested: ${{ steps.fork-tests.outputs.sha }}')
    const lane = job('fork-host-tests')
    expect(lane).toContain(`runs-on: \${{ fromJSON(needs.runner.outputs.mac || '"macos-15"') }}`)
    // After the template lanes, so it never takes the Mac runner build-mac's template waits for.
    expect(lane).toContain('needs: [runner, sync, orcad-template]')
    expect(lane).toContain("!cancelled() && github.repository != 'stablyai/orca'")
    expect(lane).toContain("needs.sync.result == 'success'")
    expect(lane).toContain("needs.sync.outputs.fork_tested != ''")
    expect(lane).toContain('ref: ${{ needs.sync.outputs.fork_tested }}')
    expect(lane).toContain('install-electron-package-binary.mjs')
    const run = lane.indexOf('node config/scripts/fork/fork-tests.mjs list-host')
    expect(run).toBeGreaterThan(-1)
    expect(lane.indexOf('pnpm test $filters')).toBeGreaterThan(run)
  })

  it('leaves the display files to the Linux job only on a Mac with no GUI session', () => {
    const list = (command, noDisplay) => {
      const out = []
      const { stdout, stderr } = {
        stdout: process.stdout.write,
        stderr: process.stderr.write
      }
      process.stdout.write = (text) => out.push(text) > 0
      process.stderr.write = () => true
      try {
        expect(main(command, root, noDisplay)).toBe(0)
      } finally {
        process.stdout.write = stdout
        process.stderr.write = stderr
      }
      return out.join('').trim().split('\n')
    }
    const display = displayLaneFilters(root)
    // Upstream v1.4.323 removed the three real-Electron grab tests, so none may be recorded; the job
    // then says so and runs nothing (it never passes an empty filter to pnpm test).
    expect(list('list-host-display')).toEqual(display.length > 0 ? display : [''])
    expect(list('list-host', () => null)).toEqual(hostLaneFilters(root))
    if (process.platform === 'darwin') {
      const files = list('list-host', () => 'no GUI session')
      expect(files.length).toBeGreaterThan(0)
      expect([...files, ...display].sort()).toEqual(hostLaneFilters(root).sort())
    }
    const lane = job('fork-display-tests')
    expect(lane).toContain('runs-on: ubuntu-latest')
    expect(lane).toContain("needs.sync.outputs.fork_tested != ''")
    expect(lane).toContain('node config/scripts/fork/fork-tests.mjs list-host-display')
  })

  it('runs every host record this checkout has, so check passes with none unrun', () => {
    const { records } = parseRecords(readFileSync(path.join(root, RECORDS_FILE), 'utf8'))
    const host = records.filter(({ kind }) => kind === 'host')
    const lane = hostLaneFilters(root)
    for (const { file, needs } of host) {
      if (HOST_LANE_NEEDS.includes(needs)) {
        expect(lane).toContain(file)
      } else {
        expect(forkTestFilters(root)).toContain(file)
      }
    }
    expect(lane.length).toBeGreaterThanOrEqual(3)
    expect(checkRepo(root).unrun).toEqual([])
  })
})

describe('fork-tests.mjs check on a fixture checkout', () => {
  function checkout(records) {
    const dir = mkdtempSync(path.join(tmpdir(), 'fork-check-'))
    for (const [file, text] of Object.entries({
      [EXTRAS_FILE]: '# none\n',
      [RECORDS_FILE]: records.join('\n'),
      'src/a/electron.electron.test.ts': "it('a', () => {})\n",
      'src/a/other.test.ts': "it('b', () => {})\n"
    })) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      writeFileSync(path.join(dir, file), text)
    }
    return dir
  }

  function runCheck(dir) {
    const out = []
    const write = (chunk) => (out.push(String(chunk)), true)
    const [stdout, stderr] = [process.stdout.write, process.stderr.write]
    process.stdout.write = write
    process.stderr.write = write
    try {
      return { code: main('check', dir), out: out.join('') }
    } finally {
      process.stdout.write = stdout
      process.stderr.write = stderr
    }
  }

  it('passes when the host lane runs the recorded host file, and lists it for the lane', () => {
    const dir = checkout(['src/a/electron.electron.test.ts | host | display | real Electron'])
    try {
      expect(runCheck(dir).code).toBe(0)
      expect(hostLaneFilters(dir)).toEqual(['src/a/electron.electron.test.ts'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails, naming the file, on a recorded file no step or lane runs', () => {
    const dir = checkout([
      'src/a/electron.electron.test.ts | host | display | real Electron',
      'src/a/other.test.ts | host | gpu | needs a graphics card'
    ])
    try {
      const { code, out } = runCheck(dir)
      expect(code).toBe(1)
      expect(out).toContain('src/a/other.test.ts: recorded in')
      expect(out).toContain('run by no Fork sync step or lane')
      expect(out).not.toContain('src/a/electron.electron.test.ts: recorded')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails on a flaky file left out of the extras', () => {
    const dir = checkout(['src/a/other.test.ts | flaky | none | fixed elsewhere'])
    try {
      expect(runCheck(dir).code).toBe(1)
      writeFileSync(path.join(dir, EXTRAS_FILE), 'src/a/other.test.ts\n')
      expect(runCheck(dir).code).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
