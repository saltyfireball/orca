// BAD-2181: the pull request card's own read, with only gh stood in for.
import { beforeEach, expect, it, vi } from 'vitest'

const github = vi.hoisted((): { classic: string[]; ruled: string[] } => ({
  classic: [],
  ruled: []
}))
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async (args: string[]) => {
    const query = args.find((arg) => arg.startsWith('query=')) ?? ''
    // Only what the query asks for comes back, as from GitHub.
    const ref = {
      ...(query.includes('requiredStatusCheckContexts')
        ? { refUpdateRule: { requiredStatusCheckContexts: github.classic } }
        : {}),
      rules: {
        nodes: query.includes('requiredStatusChecks {')
          ? [
              {
                type: 'REQUIRED_STATUS_CHECKS',
                parameters: { requiredStatusChecks: github.ruled.map((context) => ({ context })) }
              }
            ]
          : []
      }
    }
    return { stdout: JSON.stringify({ data: { repository: { ref } } }), stderr: '' }
  }
}))

import { repositoryMergeMetadataCache } from '../../github/client/detect/repository-merge-metadata-cache'
import { hydratePullRequestLookupData } from '../../github/client/lookup/pull-request-lookup-hydration'
import { assemblePRRefreshFoundOutcome } from '../../github/client/lookup/pr-refresh-outcome-assembly'

beforeEach(() => repositoryMergeMetadataCache.clear())

async function card(mergeStateStatus: string, conclusion = 'SUCCESS') {
  const repo = { owner: 'acme', repo: 'app' }
  const data = await hydratePullRequestLookupData(
    repo,
    {
      number: 7,
      title: 'Add a page',
      state: 'OPEN',
      url: 'https://github.com/acme/app/pull/7',
      updatedAt: '2026-01-05T12:00:00Z',
      mergeable: 'MERGEABLE',
      mergeStateStatus,
      baseRefName: 'main',
      headRefOid: 'a'.repeat(40),
      checksUnavailable: false,
      statusCheckRollup: [{ name: 'lint', status: 'COMPLETED', conclusion }]
    },
    {},
    'local'
  )
  const outcome = assemblePRRefreshFoundOutcome({
    data,
    dataRepo: repo,
    dataHeadRepo: repo,
    stack: undefined,
    mergeable: 'MERGEABLE',
    stackMergeMetadata: undefined,
    confirmedContainedHeadOid: null,
    headDivergedFromMergedPRAtOid: null,
    conflictSummary: undefined
  })
  return outcome.kind === 'found' ? outcome.pr : null
}

it('does not say passed while a required check has not reported', async () => {
  github.classic = ['lint']
  github.ruled = ['all passed']
  expect(await card('BLOCKED')).toMatchObject({
    checksStatus: 'pending',
    checksFinal: false,
    checksSummary: { passed: 1, pending: 1, total: 2 }
  })
  expect(await card('BLOCKED', 'FAILURE')).toMatchObject({ checksStatus: 'failure' })
})

it('says passed once every required check reported, or GitHub says the rules are met', async () => {
  github.classic = ['lint']
  github.ruled = []
  expect(await card('BLOCKED')).toMatchObject({ checksStatus: 'success', checksFinal: true })
  repositoryMergeMetadataCache.clear()
  github.ruled = ['all passed']
  expect(await card('CLEAN')).toMatchObject({ checksStatus: 'success' })
})
