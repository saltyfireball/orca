// A hosted runner GitHub never hands out (macOS arm64 capacity) leaves its job cancelled after
// about 15 minutes with no runner and no steps, which fails the release run. Run in the last job
// of fork-sync: when a job of this run was cancelled that way, dispatch one more run with the
// same inputs. Usage: node config/scripts/fork/fork-unacquired-retry.mjs
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

/** A job GitHub cancelled without ever assigning it a runner. */
export function unacquiredJobs(jobs) {
  return jobs.filter(
    (job) => job.conclusion === 'cancelled' && !job.runner_name && (job.steps ?? []).length === 0
  )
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
    ...flag('unacquired_retry', 'true')
  ]
}

function main(env) {
  if (env.UNACQUIRED_RETRY === 'true') {
    console.log('This run is already the retry: no second one.')
    return
  }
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
  const jobs = out
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const stuck = unacquiredJobs(jobs)
  if (stuck.length === 0) {
    console.log('No job was left without a runner.')
    return
  }
  console.log(`No runner was assigned to: ${stuck.map((job) => job.name).join(', ')}`)
  execFileSync('gh', retryArgs('fork-sync.yml', env), { stdio: 'inherit' })
  console.log('Dispatched one retry run with the same inputs.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env)
}
