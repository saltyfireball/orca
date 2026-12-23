// BAD-1978: fork-sync's Linux x64 jobs run on the owner's own Linux runners (label blackfish-linux)
// when the workflow runs from main and a runner was seen online lately, and on ubuntu-latest
// otherwise. The runner's job-started hook refuses anything but the fork's own workflows run from
// main, and its cleanup hook leaves no process, credential, temp file or checkout for the next job.
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const here = import.meta.dirname
const repoRoot = resolve(here, '../../../..')
const workflow = parse(readFileSync(join(repoRoot, '.github/workflows/fork-sync.yml'), 'utf8'))
const LINUX = '${{ fromJSON(needs.runner.outputs.linux || \'"ubuntu-latest"\') }}'

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

// A runner folder with the hooks installed as on the machine: ROOT/hooks/*.sh.
function runnerFolder({ stubCleanup = false } = {}) {
  const root = tempDir('linux-runner-')
  mkdirSync(join(root, 'hooks'))
  copyFileSync(join(here, 'job-started.sh'), join(root, 'hooks', 'job-started.sh'))
  if (stubCleanup) {
    writeFileSync(join(root, 'hooks', 'job-cleanup.sh'), '#!/bin/bash\necho cleaned\n', {
      mode: 0o755
    })
  } else {
    copyFileSync(join(here, 'job-cleanup.sh'), join(root, 'hooks', 'job-cleanup.sh'))
  }
  return root
}

const main = {
  GITHUB_REPOSITORY: 'saltyfireball/orca',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: 'saltyfireball/orca/.github/workflows/fork-sync.yml@refs/heads/main'
}

// The workflow checks come first; the runner-user check (BAD-2054) is passed here with the logged
// owner-run override, and is tested in setup-runner-user.test.mjs.
function jobStarted(env) {
  const root = runnerFolder({ stubCleanup: true })
  return spawnSync('bash', [join(root, 'hooks', 'job-started.sh')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      BLACKFISH_RUNNER_USER: 'no-such-runner-user',
      BLACKFISH_RUNNER_OWNER_RUN: '1',
      ...env
    }
  })
}

describe('job-started hook', () => {
  it.each(['workflow_dispatch', 'schedule', 'push'])(
    'runs fork-sync from main on %s, then cleans up',
    (event) => {
      const result = jobStarted({ ...main, GITHUB_EVENT_NAME: event })
      expect(result.status).toBe(0)
      expect(result.stdout).toMatch(/\ncleaned\n$/)
    }
  )

  it.each([
    ['a pull request', { GITHUB_EVENT_NAME: 'pull_request', GITHUB_REF: 'refs/pull/7/merge' }],
    ['a pull_request_target', { GITHUB_EVENT_NAME: 'pull_request_target' }],
    ['another branch', { GITHUB_REF: 'refs/heads/feature' }],
    [
      "a branch's copy of the workflow",
      {
        GITHUB_WORKFLOW_REF: 'saltyfireball/orca/.github/workflows/fork-sync.yml@refs/heads/feature'
      }
    ],
    [
      'another workflow',
      { GITHUB_WORKFLOW_REF: 'saltyfireball/orca/.github/workflows/ci.yml@refs/heads/main' }
    ],
    [
      'another repository',
      {
        GITHUB_REPOSITORY: 'someone/orca',
        GITHUB_WORKFLOW_REF: 'someone/orca/.github/workflows/fork-sync.yml@refs/heads/main'
      }
    ],
    ['no GitHub values at all', { GITHUB_REPOSITORY: '', GITHUB_EVENT_NAME: '', GITHUB_REF: '' }]
  ])('refuses %s before cleaning anything', (_name, change) => {
    const result = jobStarted({ ...main, ...change })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('::error::This runner only runs')
    expect(result.stdout).not.toContain('cleaned')
  })
})

// The cleanup hook is bash 4 and /proc: Linux only, like the runners.
describe.skipIf(process.platform !== 'linux')('job-cleanup hook', () => {
  function layout() {
    const root = runnerFolder()
    const workspace = join(root, '_work', 'orca', 'orca')
    for (const dir of [
      join(workspace, '.git'),
      join(root, '_work', '_actions', 'actions', 'checkout'),
      join(root, '_work', '_tool', 'node'),
      join(root, '_tmp', 'orca-server-smoke-x'),
      join(root, '_home', '.ssh'),
      join(root, '_home', '.config', 'gh'),
      join(root, '_home', '.cache', 'electron'),
      join(root, '_home', '.local', 'share', 'pnpm')
    ]) {
      mkdirSync(dir, { recursive: true })
    }
    writeFileSync(join(workspace, 'left-behind.txt'), 'x')
    writeFileSync(join(root, '_home', '.git-credentials'), 'secret')
    return { root, workspace }
  }

  function cleanup(root, env = {}) {
    return spawnSync('bash', [join(root, 'hooks', 'job-cleanup.sh')], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env }
    })
  }

  it('empties the workspace, temp dir and credentials, and keeps the caches', () => {
    const { root, workspace } = layout()
    const result = cleanup(root, { BLACKFISH_RUNNER_MIN_FREE_GB: '0' })
    expect(result.status).toBe(0)
    expect(existsSync(workspace)).toBe(true)
    expect(readdirSync(workspace)).toEqual([])
    expect(readdirSync(join(root, '_tmp'))).toEqual([])
    expect(existsSync(join(root, '_home', '.ssh'))).toBe(false)
    expect(existsSync(join(root, '_home', '.config', 'gh'))).toBe(false)
    expect(existsSync(join(root, '_home', '.git-credentials'))).toBe(false)
    expect(existsSync(join(root, '_home', '.cache', 'electron'))).toBe(true)
    expect(existsSync(join(root, '_home', '.local', 'share', 'pnpm'))).toBe(true)
    expect(existsSync(join(root, '_work', '_actions', 'actions', 'checkout'))).toBe(true)
    expect(existsSync(join(root, '_work', '_tool', 'node'))).toBe(true)
  })

  it('empties only its own TMPDIR: /tmp/blackfish-runner-N for folder actions-runner-blackfish-N', () => {
    // A runner folder with the real name shape, so the hook can work out its own temp dir.
    const id = `t${process.pid}x${Math.floor(Math.random() * 1e9)}`
    const root = join(tempDir('linux-runner-named-'), `actions-runner-blackfish-${id}`)
    mkdirSync(join(root, 'hooks'), { recursive: true })
    copyFileSync(join(here, 'job-cleanup.sh'), join(root, 'hooks', 'job-cleanup.sh'))
    const own = `/tmp/blackfish-runner-${id}`
    const other = `/tmp/blackfish-runner-${id}other`
    for (const dir of [own, other, join(own, 'below')]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'file'), 'x')
    }
    dirs.push(own, other)
    const env = (tmp) => writeFileSync(join(root, '.env'), `HOME=${root}/_home\nTMPDIR=${tmp}\n`)
    const run = () => expect(cleanup(root, { BLACKFISH_RUNNER_MIN_FREE_GB: '0' }).status).toBe(0)

    // Never another runner's, a folder below its own, a path with .., or the job's own temp dir.
    const outside = tempDir('linux-runner-outside-')
    writeFileSync(join(outside, 'keep-me'), 'x')
    for (const tmp of [
      other,
      join(own, 'below'),
      `${own}/../blackfish-runner-${id}other`,
      outside
    ]) {
      env(tmp)
      run()
      expect(existsSync(join(tmp, tmp === outside ? 'keep-me' : 'file')), tmp).toBe(true)
    }
    expect(readdirSync(join(root, '_tmp'))).toEqual([])

    env(own)
    run()
    expect(readdirSync(own)).toEqual([])
    expect(readdirSync(other)).toEqual(['file'])
  })

  it('takes no TMPDIR outside its folder when the folder is not named like a runner', () => {
    const { root } = layout()
    const outside = tempDir('linux-runner-outside-')
    writeFileSync(join(outside, 'keep-me'), 'x')
    writeFileSync(join(root, '.env'), `TMPDIR=${outside}\n`)
    expect(cleanup(root, { BLACKFISH_RUNNER_MIN_FREE_GB: '0' }).status).toBe(0)
    expect(readdirSync(outside)).toEqual(['keep-me'])
    expect(readdirSync(join(root, '_tmp'))).toEqual([])
  })

  it('drops the caches when the disk is short of room', () => {
    const { root } = layout()
    const result = cleanup(root, { BLACKFISH_RUNNER_MIN_FREE_GB: '999999999' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("removing the runner's caches")
    expect(existsSync(join(root, '_home', '.cache'))).toBe(false)
    expect(existsSync(join(root, '_home', '.local', 'share', 'pnpm'))).toBe(false)
    expect(existsSync(join(root, '_work', '_tool'))).toBe(false)
  })

  it('stops a process a job left running in the runner folders, and nothing else', async () => {
    const { root } = layout()
    // A daemon whose command line names the workspace, and one with only its working folder there.
    const byName = spawn('bash', ['-c', `exec -a "${root}/_work/orca/orca/daemon" sleep 300`], {
      stdio: 'ignore'
    })
    const byCwd = spawn('sleep', ['301'], { cwd: join(root, '_tmp'), stdio: 'ignore' })
    const bystander = spawn('sleep', ['302'], { stdio: 'ignore' })
    const exited = (child) => new Promise((done) => child.once('exit', () => done(true)))
    const gone = Promise.all([exited(byName), exited(byCwd)])
    try {
      await new Promise((done) => setTimeout(done, 200))
      const result = cleanup(root, { BLACKFISH_RUNNER_MIN_FREE_GB: '0' })
      expect(result.status).toBe(0)
      await expect(gone).resolves.toEqual([true, true])
      expect(bystander.exitCode).toBeNull()
      expect(bystander.signalCode).toBeNull()
    } finally {
      for (const child of [byName, byCwd, bystander]) {
        child.kill('SIGKILL')
      }
    }
  })
})

describe('fork-sync Linux runner pick', () => {
  const pick = workflow.jobs.runner.steps.find((step) => step.id === 'pick')

  function choose(env) {
    const out = join(tempDir('linux-runner-pick-'), 'output')
    writeFileSync(out, '')
    const result = spawnSync('bash', ['-c', pick.run], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env }
    })
    expect(result.status).toBe(0)
    return readFileSync(out, 'utf8').trim()
  }

  const now = () => String(Math.floor(Date.now() / 1000))

  it('picks the blackfish-linux runner from main while one was seen lately', () => {
    expect(choose({ FROM_MAIN: 'true', SEEN: now() })).toBe(
      'linux=["self-hosted","blackfish-linux"]'
    )
  })

  it.each([
    ['a run not from main', { FROM_MAIN: 'false', SEEN: now() }],
    ['a stale heartbeat', { FROM_MAIN: 'true', SEEN: String(Number(now()) - 700) }],
    ['a machine with no room', { FROM_MAIN: 'true', SEEN: '0' }],
    ['no heartbeat at all', { FROM_MAIN: 'true', SEEN: '' }],
    ['a value that is not a time', { FROM_MAIN: 'true', SEEN: '$(touch /tmp/x)' }]
  ])('falls back to ubuntu-latest on %s', (_name, env) => {
    expect(choose(env)).toBe('linux="ubuntu-latest"')
  })

  it('counts only a dispatch or a schedule of fork-sync on main as from main', () => {
    const fromMain = pick.env.FROM_MAIN.replace(/\s+/g, ' ')
    expect(fromMain).toContain(
      "(github.event_name == 'workflow_dispatch' || github.event_name == 'schedule')"
    )
    expect(fromMain).toContain("github.ref == 'refs/heads/main'")
    expect(fromMain).toContain(
      "github.workflow_ref == format('{0}/.github/workflows/fork-sync.yml@refs/heads/main', github.repository)"
    )
    expect(pick.env.SEEN).toBe('${{ vars.BLACKFISH_LINUX_RUNNER_SEEN }}')
    const forkTests = workflow.jobs.sync.steps.find((step) => step.name === 'Fork tests')
    expect(forkTests.env.FORK_TEST_WORKERS).toBe(
      "${{ runner.environment == 'github-hosted' && '2' || '4' }}"
    )
    expect(forkTests.run).toContain('--maxWorkers="$FORK_TEST_WORKERS"')
    expect(workflow.jobs.runner['runs-on']).toBe('ubuntu-latest')
  })

  it('moves the Linux x64 jobs, each waiting for the pick', () => {
    const moved = Object.entries(workflow.jobs)
      .filter(([, job]) => job['runs-on'] === LINUX)
      .map(([name]) => name)
    expect(moved.sort()).toEqual(
      [
        'conflict',
        'orcad-template-fork',
        'publish-orca-server-linux',
        'publish-windows',
        'retry-unacquired',
        'status',
        'sync'
      ].sort()
    )
    for (const name of moved) {
      const needs = [workflow.jobs[name].needs].flat()
      expect(needs, name).toContain('runner')
    }
  })

  it('leaves every other job on its own runner', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const runsOn = JSON.stringify(job['runs-on'] ?? '')
      if (job['runs-on'] !== LINUX) {
        expect(runsOn, name).not.toContain('blackfish-linux')
      }
    }
    expect(workflow.jobs['fork-display-tests']['runs-on']).toBe('ubuntu-latest')
    expect(workflow.jobs['orca-server-linux'].uses).toBe(
      './.github/workflows/orca-server-artifact.yml'
    )
  })
})

// /proc/meminfo: Linux only, like the runners.
describe.skipIf(process.platform !== 'linux')('heartbeat', () => {
  // A runner folder whose .env PATH finds a git of the given version, a gh that logs its calls, and
  // a ps of its own: inside a runner job the real one lists this test run as the runner's work.
  function beat(gitVersion, { online = 1, maxLoad = 1_000_000, processes = [] } = {}) {
    const dir = tempDir('linux-runner-heartbeat-')
    const jobBin = join(dir, 'job-bin')
    const ghBin = join(dir, 'gh-bin')
    mkdirSync(jobBin)
    mkdirSync(ghBin)
    if (gitVersion) {
      writeFileSync(join(jobBin, 'git'), `#!/bin/sh\necho "git version ${gitVersion}"\n`, {
        mode: 0o755
      })
    }
    writeFileSync(join(dir, '.env'), `HOME=${dir}/_home\nPATH=${jobBin}\n`)
    const log = join(dir, 'gh.log')
    writeFileSync(
      join(ghBin, 'gh'),
      `#!/bin/sh\nif [ "$1" = api ]; then echo ${online}; else echo "$*" >>"${log}"; fi\n`,
      { mode: 0o755 }
    )
    writeFileSync(join(dir, 'processes'), processes.map((line) => `${line}\n`).join(''))
    writeFileSync(join(ghBin, 'ps'), `#!/bin/sh\ncat "${dir}/processes"\n`, { mode: 0o755 })
    const result = spawnSync('bash', [join(here, 'heartbeat.sh'), dir], {
      encoding: 'utf8',
      env: {
        PATH: `${ghBin}:/usr/bin:/bin`,
        BLACKFISH_RUNNER_MIN_FREE_GB: '0',
        BLACKFISH_RUNNER_MIN_MEM_GB: '0',
        BLACKFISH_RUNNER_MAX_LOAD: String(maxLoad)
      }
    })
    expect(result.status).toBe(0)
    const call = readFileSync(log, 'utf8').trim()
    expect(call).toMatch(
      /^variable set BLACKFISH_LINUX_RUNNER_SEEN -R saltyfireball\/orca --body \d+$/
    )
    return { value: Number(call.split(' ').pop()), stdout: result.stdout }
  }

  it('writes the time while a runner is online and the jobs have a new enough git', () => {
    expect(beat('2.56.1').value).toBeGreaterThan(1_700_000_000)
    expect(beat('2.48.0').value).toBeGreaterThan(1_700_000_000)
  })

  it('writes 0 when the jobs would find an older git, or none', () => {
    const old = beat('2.43.0')
    expect(old.value).toBe(0)
    expect(old.stdout).toContain("the jobs' git is 2.43.0")
    expect(beat('').value).toBe(0)
  })

  it('writes 0 while the machine is busy with its own work', () => {
    const busy = beat('2.56.1', { maxLoad: -1 })
    expect(busy.value).toBe(0)
    expect(busy.stdout).toContain("from the machine's own work")
  })

  it("does not count the runners' own running jobs as the machine's work", () => {
    const unit = '0::/system.slice/blackfish-runner@1.service'
    const running = Array(100_000).fill(`R ${unit}`)
    expect(beat('2.56.1', { maxLoad: -1, processes: running }).value).toBeGreaterThan(1_700_000_000)
    const others = [`S ${unit}`, 'R 0::/system.slice/render.service']
    expect(beat('2.56.1', { maxLoad: -1, processes: others }).value).toBe(0)
  })

  it('writes 0 when no runner is online', () => {
    const none = beat('2.56.1', { online: 0 })
    expect(none.value).toBe(0)
    expect(none.stdout).toContain('no blackfish-linux runner online')
  })
})
