import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { decide, retryArgs, unacquiredJobs } from './fork-unacquired-retry.mjs'

const repoRoot = resolve(import.meta.dirname, '../../..')
const script = resolve(import.meta.dirname, 'fork-unacquired-retry.mjs')

const ran = (name, conclusion = 'success') => ({
  name,
  conclusion,
  runner_name: 'GitHub Actions 1',
  steps: [{}]
})
const noRunner = (name) => ({
  name,
  conclusion: 'cancelled',
  runner_name: '',
  steps: []
})

// The shape of a release run's jobs: every lane ran but the ones a test replaces.
const releaseJobs = (overrides = {}) =>
  [
    'sync',
    'orcad-template / persistence (macos-15)',
    'orcad-template / desktop_template',
    'orcad-template-fork',
    'build-mac',
    'orca-server-linux / package (x64, ubuntu-24.04)',
    'orca-server-linux / package (arm64, ubuntu-24.04-arm)',
    'publish-orca-server-linux',
    'status'
  ].map((name) => overrides[name] ?? ran(name))

const env = (extra = {}) => ({
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_RUN_ID: '101',
  GITHUB_RUN_ATTEMPT: '1',
  FORCE_BUILD: 'false',
  SKIP_UPSTREAM: 'false',
  UNACQUIRED_RETRY: 'false',
  BUILD_MAC_RESULT: 'success',
  FORK_VERSION: '1.2.3001',
  ...extra
})

describe('unacquiredJobs', () => {
  it('names only a cancelled job that never got a runner or a step', () => {
    const jobs = [
      { name: 'lane a', conclusion: 'cancelled', runner_name: '', steps: [] },
      {
        name: 'lane b',
        conclusion: 'cancelled',
        runner_name: 'GitHub Actions 7',
        steps: [{}]
      },
      { name: 'lane c', conclusion: 'failure', runner_name: '', steps: [] },
      {
        name: 'lane d',
        conclusion: 'success',
        runner_name: 'GitHub Actions 8',
        steps: [{}]
      }
    ]
    expect(unacquiredJobs(jobs).map((job) => job.name)).toEqual(['lane a'])
  })
})

describe('decide (BAD-1623)', () => {
  it('retries when build-mac is the only lane with no runner and nothing failed', () => {
    const result = decide(
      releaseJobs({ 'build-mac': noRunner('build-mac') }),
      env({ BUILD_MAC_RESULT: 'cancelled' })
    )
    expect(result.dispatch).toBe(true)
    expect(result.lines.join('\n')).toContain(
      'Dispatched one retry run with the same inputs for: build-mac.'
    )
  })

  it('dispatches no retry for a Linux lane alone once build-mac published, and says the tarballs are missing', () => {
    const lane = 'orca-server-linux / package (arm64, ubuntu-24.04-arm)'
    const result = decide(releaseJobs({ [lane]: noRunner(lane) }), env())
    expect(result.dispatch).toBe(false)
    expect(result.lines.join('\n')).toContain(
      "The Linux server tarballs are missing from release v1.2.3001; rerun this run's failed jobs (gh run rerun 101 --failed -R owner/repo)"
    )
  })

  it('retries a Linux lane with no runner when build-mac did not publish', () => {
    const lane = 'orca-server-linux / package (x64, ubuntu-24.04)'
    const result = decide(
      releaseJobs({
        [lane]: noRunner(lane),
        'build-mac': ran('build-mac', 'failure')
      }),
      env({ BUILD_MAC_RESULT: 'failure' })
    )
    expect(result.dispatch).toBe(true)
  })

  it('dispatches nothing for a job a person cancelled after it got a runner', () => {
    const result = decide(
      releaseJobs({ 'build-mac': ran('build-mac', 'cancelled') }),
      env({ BUILD_MAC_RESULT: 'cancelled' })
    )
    expect(result).toEqual({
      dispatch: false,
      lines: ['No job was left without a runner.']
    })
  })

  it('dispatches no further retry from a retry run, but names the lanes and the missing tarballs', () => {
    const lane = 'orca-server-linux / package (x64, ubuntu-24.04)'
    const result = decide(
      releaseJobs({
        'build-mac': noRunner('build-mac'),
        [lane]: noRunner(lane)
      }),
      env({ UNACQUIRED_RETRY: 'true', BUILD_MAC_RESULT: 'cancelled' })
    )
    expect(result.dispatch).toBe(false)
    const text = result.lines.join('\n')
    expect(text).toContain('This run is already the retry: no second one.')
    expect(text).toContain('The Linux server tarballs are missing')
  })
})

describe('the script as fork-sync runs it', () => {
  let dir
  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
    dir = undefined
  })

  // A stand-in `gh` on PATH: answers the jobs list from a file and logs every call.
  const run = (jobs, extra) => {
    dir = mkdtempSync(join(tmpdir(), 'unacquired-retry-'))
    const jobsFile = join(dir, 'jobs.jsonl')
    const callLog = join(dir, 'calls.log')
    const summary = join(dir, 'summary.md')
    writeFileSync(jobsFile, `${jobs.map((job) => JSON.stringify(job)).join('\n')}\n`)
    writeFileSync(summary, '')
    const gh = join(dir, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${callLog}"\nif [ "$1" = api ]; then cat "${jobsFile}"; fi\n`
    )
    chmodSync(gh, 0o755)
    writeFileSync(callLog, '')
    execFileSync(process.execPath, [script], {
      env: {
        ...env(extra),
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_STEP_SUMMARY: summary
      },
      encoding: 'utf8'
    })
    return {
      calls: readFileSync(callLog, 'utf8').split('\n').filter(Boolean),
      summary: readFileSync(summary, 'utf8')
    }
  }

  it('dispatches one retry when build-mac got no runner, and the summary names it', () => {
    const { calls, summary } = run(releaseJobs({ 'build-mac': noRunner('build-mac') }), {
      BUILD_MAC_RESULT: 'cancelled'
    })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('repos/owner/repo/actions/runs/101/attempts/1/jobs')
    expect(calls[1]).toBe(
      'workflow run fork-sync.yml -R owner/repo -f release=true -f force_build=false -f skip_upstream=false -f skip_preflight=false -f unacquired_retry=true'
    )
    expect(summary).toContain('Dispatched one retry run with the same inputs for: build-mac.')
  })

  it('dispatches nothing from a retry run', () => {
    const { calls, summary } = run(releaseJobs({ 'build-mac': noRunner('build-mac') }), {
      BUILD_MAC_RESULT: 'cancelled',
      UNACQUIRED_RETRY: 'true'
    })
    expect(calls).toHaveLength(1)
    expect(summary).toContain('This run is already the retry: no second one.')
  })
})

describe('fork-sync.yml retry-unacquired', () => {
  const job = parse(readFileSync(resolve(repoRoot, '.github/workflows/fork-sync.yml'), 'utf8'))
    .jobs['retry-unacquired']

  it('waits on build-mac and the Linux server lanes', () => {
    expect(job.needs).toEqual(
      expect.arrayContaining(['build-mac', 'orca-server-linux', 'publish-orca-server-linux'])
    )
  })

  it('runs on a cancelled need as well as a failed one, but not in a run a person cancelled', () => {
    expect(job.if).toContain('!cancelled()')
    expect(job.if).toContain("contains(needs.*.result, 'failure')")
    expect(job.if).toContain("contains(needs.*.result, 'cancelled')")
    expect(job.if).toContain('inputs.release')
  })

  it('hands the script what it decides with', () => {
    const step = job.steps.find((s) => s.run?.includes('fork-unacquired-retry.mjs'))
    expect(step.env.BUILD_MAC_RESULT).toBe('${{ needs.build-mac.result }}')
    expect(step.env.UNACQUIRED_RETRY).toBe("${{ inputs.unacquired_retry && 'true' || 'false' }}")
    expect(step.env.SKIP_PREFLIGHT).toBe("${{ inputs.skip_preflight && 'true' || 'false' }}")
  })
})

describe('retryArgs', () => {
  it('keeps the inputs and marks the run as the retry', () => {
    const args = retryArgs('fork-sync.yml', {
      GITHUB_REPOSITORY: 'owner/repo',
      FORCE_BUILD: 'true',
      SKIP_UPSTREAM: '',
      SKIP_PREFLIGHT: 'true'
    })
    expect(args).toEqual([
      'workflow',
      'run',
      'fork-sync.yml',
      '-R',
      'owner/repo',
      '-f',
      'release=true',
      '-f',
      'force_build=true',
      '-f',
      'skip_upstream=false',
      '-f',
      'skip_preflight=true',
      '-f',
      'unacquired_retry=true'
    ])
  })
})
