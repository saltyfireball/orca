// BAD-2265: the task list's row, the preview and the stack map count a required check that never
// reported, as the pull request card does. Their own reads, with only gh stood in for.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { fixtureGit } from '../../github/client/lookup/tracked-upstream-worktrees.test-support'

const github = vi.hoisted(
  (): {
    required: string[]
    base: string
    mergeState: string
    conclusion: string
    draft: boolean
    stacked: boolean
    stackRefused: boolean
    asked: string[]
  } => ({
    required: [],
    base: 'main',
    mergeState: 'BLOCKED',
    conclusion: 'SUCCESS',
    draft: false,
    stacked: false,
    stackRefused: false,
    asked: []
  })
)
const reported = () => ({
  __typename: 'CheckRun',
  name: 'lint',
  databaseId: 1,
  status: 'COMPLETED',
  conclusion: github.conclusion,
  checkSuite: { databaseId: 1 }
})
const HEAD = 'a'.repeat(40)

function answer(args: string[]): unknown {
  const query = args.find((arg) => arg.startsWith('query='))
  if (args.some((arg) => /\/pulls\/\d+$/u.test(arg))) {
    // The page also reads the body here, without the headers.
    github.asked.push(args.includes('--include') ? 'summary' : 'body')
    const base = { ref: github.base }
    return {
      number: 7,
      state: 'open',
      ...(github.stacked ? { stack: { number: 3, position: 2, size: 2, base } } : {})
    }
  }
  const field = (name: string) =>
    args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1)
  const pr = {
    number: Number(query ? field('number') : args[2]),
    title: 'Add a page',
    url: `https://github.com/acme/app/pull/${query ? field('number') : args[2]}`,
    updatedAt: '2026-01-05T12:00:00Z',
    state: 'OPEN',
    isDraft: github.draft,
    headRefName: 'page',
    baseRefName: github.stacked ? 'below' : github.base,
    headRefOid: HEAD,
    headRepositoryOwner: { login: 'acme' },
    mergeable: 'MERGEABLE',
    mergeStateStatus: github.mergeState,
    autoMergeRequest: null
  }
  if (!query) {
    github.asked.push('view')
    return pr
  }
  if (query.includes('refUpdateRule')) {
    github.asked.push(`rules ${field('branch')}`)
    const required = field('branch') === github.base ? github.required : []
    const ref = { refUpdateRule: { requiredStatusCheckContexts: required }, rules: { nodes: [] } }
    return { data: { repository: { ref } } }
  }
  const rollup = { state: github.conclusion, contexts: { nodes: [reported()] } }
  if (query.includes('entries(first')) {
    github.asked.push('stack')
    // Only what the query asks for comes back, as from GitHub.
    const statusCheckRollup = query.includes('contexts(first') ? rollup : { state: rollup.state }
    const entries = {
      nodes: [{ position: 1, pullRequest: { ...pr, number: 7, statusCheckRollup } }]
    }
    return {
      data: {
        repository: {
          pullRequest: { stack: { number: 3, size: 1, baseRefName: github.base, entries } }
        }
      }
    }
  }
  if (query.includes('issueOrPullRequest')) {
    github.asked.push('preview')
    const none = { nodes: [], pageInfo: { hasNextPage: false } }
    const contexts = { ...rollup.contexts, totalCount: 1, pageInfo: { hasNextPage: false } }
    const issueOrPullRequest = {
      ...pr,
      __typename: 'PullRequest',
      pullState: 'OPEN',
      author: null,
      labels: none,
      assignees: none,
      reviewRequests: none,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      stack: github.stacked ? { baseRefName: github.base } : null,
      statusCheckRollup: { ...rollup, contexts }
    }
    return { data: { repository: { issueOrPullRequest } } }
  }
  github.asked.push('checks')
  const page = { pageInfo: { hasNextPage: false, endCursor: null } }
  const commit = {
    oid: HEAD,
    statusCheckRollup: { contexts: { nodes: [reported()], ...page } },
    checkSuites: { nodes: [], ...page }
  }
  // Only what the query asks for comes back, as from GitHub.
  const asksStack = query.includes('stack { baseRefName }')
  const stack = github.stacked && !github.stackRefused ? { baseRefName: github.base } : null
  const refused = { type: 'FORBIDDEN', path: ['repository', 'pullRequest', 'stack'] }
  return {
    data: {
      repository: {
        pullRequest: { ...pr, commits: { nodes: [{ commit }] }, ...(asksStack ? { stack } : {}) }
      }
    },
    ...(asksStack && github.stackRefused ? { errors: [refused] } : {})
  }
}
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async (args: string[]) => {
    if (args.some((arg) => arg.includes('rate_limit'))) {
      throw new Error('no budget read here')
    }
    const reply = answer(args)
    const headers =
      args.includes('--include') && args[1] !== 'graphql' ? 'HTTP/2.0 200 OK\r\n\r\n' : ''
    const stdout = headers + JSON.stringify(reply)
    // gh exits nonzero whenever the answer carries errors.
    if (typeof reply === 'object' && reply !== null && 'errors' in reply) {
      throw Object.assign(new Error('gh: refused'), { stdout, stderr: '' })
    }
    return { stdout, stderr: '' }
  }
}))

import { repositoryMergeMetadataCache } from '../../github/client/detect/repository-merge-metadata-cache'
import { prStackSummaryCache } from '../../github/client/lookup/pr-stack-summary-cache'
import { fetchPullRequestWorkItem } from '../../github/client/fetch/work-item-fetch'
import { fetchWorkItemPreview } from '../../github/client/fetch/work-item-preview'
import { getWorkItemDetails } from '../../github/work-items/work-item-details'
import { hydrateGitHubPRStack } from '../../github/pull-requests/stacks/github-pr-stack'

const repo = { owner: 'acme', repo: 'app', host: 'github.com' }
let stackNumber = 3
let folder = ''
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-required-checks-'))
  fixtureGit(folder, 'init', '--quiet')
  fixtureGit(folder, 'remote', 'add', 'origin', 'https://github.com/acme/app.git')
})
afterAll(() => removeTempDirs([folder]))
beforeEach(() => {
  repositoryMergeMetadataCache.clear()
  prStackSummaryCache.clear()
  Object.assign(github, {
    required: ['lint', 'all passed'],
    mergeState: 'BLOCKED',
    conclusion: 'SUCCESS',
    draft: false,
    stacked: false,
    stackRefused: false,
    asked: []
  })
})

/** The row's read, as the task list asks for it. */
const row = (number = 7) =>
  fetchPullRequestWorkItem('/work/app', repo, number, null, {}, { omitMergeSettings: true })
const preview = () => fetchWorkItemPreview('/work/app', repo, 7, 'pr')
/** What the opened pull request says, which the app writes back to its row. */
const details = async () =>
  (await getWorkItemDetails(folder, 7, 'pr', null, {}, undefined, repo))?.item.checksSummary
const stack = async (scope = `case ${stackNumber++}`) => {
  const summary = { number: 3, position: 1, size: 1, baseRefName: 'main' }
  const read = await hydrateGitHubPRStack(repo, 7, summary, {}, undefined, scope)
  return read.entries?.[0]?.checksStatus
}

it('says pending in the row, the preview and the stack map while a required check is missing', async () => {
  const pending = { state: 'pending', passed: 1, pending: 1, total: 2 }
  expect((await row())?.checksSummary).toMatchObject(pending)
  expect(await preview()).toMatchObject({ checksStatus: 'pending', checksSummary: pending })
  expect(await stack()).toBe('pending')
  expect(await details()).toMatchObject(pending)

  github.conclusion = 'FAILURE'
  expect((await row())?.checksSummary?.state).toBe('failure')
  expect((await preview())?.checksStatus).toBe('failure')
  expect(await stack()).toBe('failure')
})

it('looks as before with no rules, once the rules are met, and for a draft', async () => {
  for (const change of [{ required: [] }, { mergeState: 'CLEAN' }, { draft: true }]) {
    repositoryMergeMetadataCache.clear()
    Object.assign(github, { required: ['all passed'], mergeState: 'BLOCKED', draft: false }, change)
    expect((await row())?.checksSummary).toMatchObject({ state: 'success', total: 1 })
    expect(await preview()).toMatchObject({ checksStatus: 'success', checksSummary: { total: 1 } })
    expect(await stack()).toBe('success')
    expect(await details()).toMatchObject({ state: 'success', total: 1 })
  }
})

it('reads the rules once for all rows of a base branch', async () => {
  await Promise.all([row(1), row(2), row(3)])
  await row(4)
  expect(github.asked.filter((asked) => asked === 'rules main')).toHaveLength(1)
  expect(github.asked).toHaveLength(4 * 2 + 1)
})

it('takes the rules a stacked pull request is previewed by from the base of its stack', async () => {
  github.stacked = true
  expect(await preview()).toMatchObject({ checksStatus: 'pending' })
})

it('counts them for the row and the opened page of a stacked pull request too (BAD-2287)', async () => {
  github.stacked = true
  const pending = { state: 'pending', passed: 1, pending: 1, total: 2 }
  expect((await row())?.checksSummary).toMatchObject(pending)
  expect(await details()).toMatchObject(pending)
  // The page's item read keeps the stack, so the page does not ask for it again.
  expect(github.asked.filter((asked) => asked === 'summary')).toHaveLength(1)

  github.required = ['lint']
  repositoryMergeMetadataCache.clear()
  expect((await row())?.checksSummary).toMatchObject({ state: 'success', total: 1 })
  expect(await details()).toMatchObject({ state: 'success', total: 1 })
})

it('asks nothing more for a stacked row, and keeps its checks when the stack is refused', async () => {
  github.stacked = true
  await row(1)
  await Promise.all([row(2), row(3)])
  // The two rules are kept per base branch, for every row.
  expect(github.asked.toSorted()).toEqual([
    'checks',
    'checks',
    'checks',
    'rules below',
    'rules main',
    'view',
    'view',
    'view'
  ])

  github.stackRefused = true
  github.asked = []
  expect((await row(4))?.checksSummary).toMatchObject({ state: 'success', total: 1 })
  expect(github.asked.toSorted()).toEqual(['checks', 'view'])
})
