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

/**
 * What to do about this attempt's jobs: whether to dispatch the retry, and the summary lines.
 * A retry run reads the release state again, so it rebuilds only what has no release yet: when
 * build-mac published and only Linux server lanes got no runner, a retry would build nothing, so
 * none is dispatched and the summary says the tarballs are missing.
 */
export function decide(jobs, env) {
  const stuck = unacquiredJobs(jobs).map((job) => job.name)
  if (stuck.length === 0) {
    return { dispatch: false, lines: ['No job was left without a runner.'] }
  }
  const lines = [`No runner was assigned to: ${stuck.join(', ')}.`]
  const linuxStuck = stuck.some(isLinuxServerJob)
  const missing = `The Linux server tarballs are missing from release v${env.FORK_VERSION || '?'}; rerun this run's failed jobs (gh run rerun ${env.GITHUB_RUN_ID} --failed -R ${env.GITHUB_REPOSITORY}) to attach them.`
  if (env.UNACQUIRED_RETRY === 'true') {
    lines.push('This run is already the retry: no second one.')
    if (linuxStuck) {
      lines.push(missing)
    }
    return { dispatch: false, lines }
  }
  if (env.BUILD_MAC_RESULT === 'success' && stuck.every(isLinuxServerJob)) {
    lines.push(
      'build-mac published the release, so a retry run would build nothing: none dispatched.'
    )
    lines.push(missing)
    return { dispatch: false, lines }
  }
  lines.push(`Dispatched one retry run with the same inputs for: ${stuck.join(', ')}.`)
  return { dispatch: true, lines }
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

function main(env) {
  const { dispatch, lines } = decide(listJobs(env), env)
  if (dispatch) {
    execFileSync('gh', retryArgs('fork-sync.yml', env), { stdio: 'inherit' })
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
