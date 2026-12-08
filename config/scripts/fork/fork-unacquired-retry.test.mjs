import { describe, expect, it } from 'vitest'
import { retryArgs, unacquiredJobs } from './fork-unacquired-retry.mjs'

describe('unacquiredJobs', () => {
  it('names only a cancelled job that never got a runner or a step', () => {
    const jobs = [
      { name: 'lane a', conclusion: 'cancelled', runner_name: '', steps: [] },
      { name: 'lane b', conclusion: 'cancelled', runner_name: 'GitHub Actions 7', steps: [{}] },
      { name: 'lane c', conclusion: 'failure', runner_name: '', steps: [] },
      { name: 'lane d', conclusion: 'success', runner_name: 'GitHub Actions 8', steps: [{}] }
    ]
    expect(unacquiredJobs(jobs).map((job) => job.name)).toEqual(['lane a'])
  })
})

describe('retryArgs', () => {
  it('keeps the inputs and marks the run as the retry', () => {
    const args = retryArgs('fork-sync.yml', {
      GITHUB_REPOSITORY: 'owner/repo',
      FORCE_BUILD: 'true',
      SKIP_UPSTREAM: ''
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
      'unacquired_retry=true'
    ])
  })
})
