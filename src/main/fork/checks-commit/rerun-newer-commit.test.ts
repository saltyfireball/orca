// BAD-2353: Rerun asks only for runs of the commit whose checks were shown. The real rerun and the
// real GraphQL checks read over a stand-in gh that reports the pull request's head and its runs.
import { beforeEach, expect, it, vi } from 'vitest'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { rerunPRChecks } from '../../github/client/check/rerun-pr-checks'
import { getPRChecks } from '../../github/client/check/get-pr-checks'
import { FORK_NEWER_COMMIT_ERROR, forkShownCommit } from '#shared/fork/checks-commit'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync: vi.fn() }))
vi.mock('../../github/repositories/github-api-repository', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveGitHubRepoExecution: async () => ({
    ownerRepo: { owner: 'acme', repo: 'widgets', host: 'github.com' },
    ghOptions: {}
  })
}))
vi.mock('../../github/client/lookup/pr-lookup-rate-limit', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  assertRateLimitBudget: async () => {}
}))

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)
const github = { head: OLD, runs: [101] }
let posted: string[] = []

beforeEach(() => {
  Object.assign(github, { head: OLD, runs: [101] })
  posted = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args.includes('POST')) {
      posted.push(String(args.at(-1)))
      return { stdout: '', stderr: '' }
    }
    const page = { hasNextPage: false, endCursor: null }
    const nodes = github.runs.map((run) => ({
      __typename: 'CheckRun',
      name: `test ${run}`,
      databaseId: run * 10,
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      detailsUrl: `https://github.com/acme/widgets/actions/runs/${run}/job/${run * 10}`,
      checkSuite: { databaseId: run, workflowRun: { databaseId: run } }
    }))
    const commit = {
      oid: github.head,
      statusCheckRollup: { contexts: { nodes, pageInfo: page } },
      checkSuites: { nodes: [], pageInfo: page }
    }
    const pullRequest = { number: 7, headRefOid: github.head, commits: { nodes: [{ commit }] } }
    return { stdout: JSON.stringify({ data: { repository: { pullRequest } } }), stderr: '' }
  })
})

const shown = async () =>
  forkShownCommit(await getPRChecks('/repo', 7, OLD, null, { noCache: true }))
const rerun = (shownHeadSha: string | undefined) =>
  rerunPRChecks('/repo', 7, { headSha: OLD, failedOnly: true, shownHeadSha })

it('reruns the failed runs of the shown commit when nobody pushed', async () => {
  const head = await shown()
  expect(head).toBe(OLD)
  expect(await rerun(head)).toEqual({ ok: true, count: 1 })
  expect(posted).toEqual(['repos/acme/widgets/actions/runs/101/rerun-failed-jobs'])
})

it('starts nothing and says so once a newer commit is there, with checks or none yet', async () => {
  const head = await shown()
  for (const runs of [[202], []]) {
    Object.assign(github, { head: NEW, runs })
    expect(await rerun(head)).toEqual({ ok: false, error: FORK_NEWER_COMMIT_ERROR })
  }
  expect(posted).toEqual([])
})

it('takes a request from an app that does not say what it showed as before', async () => {
  Object.assign(github, { head: NEW, runs: [202] })
  expect(await rerun(undefined)).toEqual({ ok: true, count: 1 })
})
