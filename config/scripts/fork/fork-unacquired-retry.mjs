// A hosted runner GitHub never hands out (macOS arm64 capacity) leaves its job cancelled after
// about 15 minutes with no runner and no steps, which fails the release run. Run in the last job
// of fork-sync: when a job of this run was cancelled that way, dispatch one more run with the
// same inputs, and say in the run summary which lanes got no runner and what the retry covers.
// Usage: node config/scripts/fork/fork-unacquired-retry.mjs
import { appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// BAD-1623: the Linux server lanes (the reusable workflow's package jobs and the upload after it).
const LINUX_SERVER_JOBS = ['orca-server-linux', 'publish-orca-server-linux']

// BAD-2087: the jobs that only test main; a run that builds nothing covers them.
const HOST_TEST_JOBS = ['fork-host-tests', 'fork-display-tests']

/** A job GitHub cancelled without ever assigning it a runner. */
export function unacquiredJobs(jobs) {
  return jobs.filter(
    (job) => job.conclusion === 'cancelled' && !job.runner_name && (job.steps ?? []).length === 0
  )
}

export function isLinuxServerJob(name) {
  return LINUX_SERVER_JOBS.some((job) => name === job || name.startsWith(`${job} / `))
}

export function retryArgs(workflow, env) {
  const flag = (name, value) => ['-f', `${name}=${value === 'true' ? 'true' : 'false'}`]
  return [
    'workflow',
    'run',
    workflow,
    '-R',
    env.GITHUB_REPOSITORY,
    ...flag('release', 'true'),
    ...flag('force_build', env.FORCE_BUILD),
    ...flag('skip_upstream', env.SKIP_UPSTREAM),
    // BAD-2019: a release dispatched past the preflight gate is retried the same way.
    ...flag('skip_preflight', env.SKIP_PREFLIGHT),
    ...flag('unacquired_retry', 'true')
  ]
}

/** A run that checks main as it is: no upstream merge, no build. */
export function checksArgs(workflow, env) {
  const inputs = { release: false, skip_upstream: true, fork_tests: true, unacquired_retry: true }
  return [
    'workflow',
    'run',
    workflow,
    '-R',
    env.GITHUB_REPOSITORY,
    ...Object.entries(inputs).flatMap(([name, value]) => ['-f', `${name}=${value}`])
  ]
}

/**
 * What to do about this attempt's jobs: whether to dispatch the retry, and the summary lines.
 * A retry run reads the release state again, so it rebuilds only what has no release yet: when
 * build-mac published and only Linux server lanes got no runner, a retry would build nothing, so
 * none is dispatched and the summary says the tarballs are missing. A host test job left over then
 * (or on a run that releases nothing) gets a run that only checks main (`dispatch: 'checks'`), unless
 * a run already waits: GitHub keeps one waiting run per concurrency group and would cancel it.
 */
export function decide(jobs, env, runWaiting = () => false) {
  const stuck = unacquiredJobs(jobs).map((job) => job.name)
  if (stuck.length === 0) {
    return { dispatch: null, lines: ['No job was left without a runner.'] }
  }
  const lines = [`No runner was assigned to: ${stuck.join(', ')}.`]
  const linuxStuck = stuck.some(isLinuxServerJob)
  const missing = `The Linux server tarballs are missing from release v${env.FORK_VERSION || '?'}; rerun this run's failed jobs (gh run rerun ${env.GITHUB_RUN_ID} --failed -R ${env.GITHUB_REPOSITORY}) to attach them.`
  if (env.UNACQUIRED_RETRY === 'true') {
    lines.push('This run is already the retry: no second one.')
    if (linuxStuck) {
      lines.push(missing)
    }
    return { dispatch: null, lines }
  }
  const hostTests = stuck.filter((name) => HOST_TEST_JOBS.includes(name))
  const nothingToBuild =
    env.RELEASE === 'false' ||
    hostTests.length === stuck.length ||
    (env.BUILD_MAC_RESULT === 'success' &&
      stuck.every((name) => isLinuxServerJob(name) || hostTests.includes(name)))
  if (!nothingToBuild) {
    lines.push(`Dispatched one retry run with the same inputs for: ${stuck.join(', ')}.`)
    return { dispatch: 'release', lines }
  }
  if (linuxStuck) {
    lines.push(
      'build-mac published the release, so a retry run would build nothing: none dispatched.'
    )
    lines.push(missing)
  }
  if (hostTests.length === 0) {
    return { dispatch: null, lines }
  }
  if (runWaiting()) {
    lines.push(
      `Another fork-sync run is waiting and a dispatch would cancel it, so ${hostTests.join(', ')} did not run. To run it: gh workflow run fork-sync.yml -R ${env.GITHUB_REPOSITORY} -f fork_tests=true -f skip_upstream=true`
    )
    return { dispatch: null, lines }
  }
  lines.push(`Dispatched one run that only checks main for: ${hostTests.join(', ')}.`)
  return { dispatch: 'checks', lines }
}

function listJobs(env) {
  const out = execFileSync(
    'gh',
    [
      'api',
      '--paginate',
      `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`,
      '--jq',
      '.jobs[]'
    ],
    { encoding: 'utf8' }
  )
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function forkSyncRunWaiting(env) {
  const url = `repos/${env.GITHUB_REPOSITORY}/actions/workflows/fork-sync.yml/runs?status=pending&per_page=1`
  return Number(execFileSync('gh', ['api', url, '--jq', '.total_count'], { encoding: 'utf8' })) > 0
}

function main(env) {
  const { dispatch, lines } = decide(listJobs(env), env, () => forkSyncRunWaiting(env))
  if (dispatch) {
    const args = dispatch === 'checks' ? checksArgs : retryArgs
    execFileSync('gh', args('fork-sync.yml', env), { stdio: 'inherit' })
  }
  for (const line of lines) {
    console.log(line)
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `### Runner retry\n\n${lines.join('\n\n')}\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env)
}
