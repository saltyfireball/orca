import type {
  CheckStatus,
  GitHubPRStack,
  GitHubPRStackEntry,
  PRMergeableState,
  PRReviewDecision,
  PRState
} from '#shared/github/pull-requests/pull-request-types'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { codeHostReadExecutionScope as githubReadExecutionScope } from '../../../source-control/code-host-read-execution-scope'
import { githubHostExecOptions } from '../../repositories/github-repository-host'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import type { GitHubRepoExecOptions } from '../../repositories/github-api-repository'
import { forkUnreportedChecks } from '../../../fork/required-checks/required-checks'
import { detectRepositoryMergeMetadata } from '../../client/detect/repository-merge-metadata'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../../api/rate-limit'

const STACK_CACHE_TTL_MS = 30_000
const STACK_CACHE_MAX_ENTRIES = 256

type CachedStackDetails = {
  value: Omit<GitHubPRStack, 'position'> | null
  expiresAt: number
}

type GraphQLStackEntry = {
  position?: unknown
  pullRequest?: {
    number?: unknown
    title?: unknown
    url?: unknown
    updatedAt?: unknown
    state?: unknown
    isDraft?: unknown
    headRefName?: unknown
    headRefOid?: unknown
    mergeable?: unknown
    reviewDecision?: unknown
    mergeStateStatus?: unknown
    statusCheckRollup?: {
      state?: unknown
      contexts?: { pageInfo?: { hasNextPage?: unknown }; nodes?: unknown[] | null } | null
    } | null
  } | null
}

type GraphQLStackResponse = {
  data?: {
    repository?: {
      pullRequest?: {
        stack?: {
          number?: unknown
          size?: unknown
          baseRefName?: unknown
          entries?: { nodes?: (GraphQLStackEntry | null)[] | null } | null
        } | null
      } | null
    } | null
  }
}

const stackDetailsCache = new Map<string, CachedStackDetails>()
const stackDetailsInFlight = new Map<string, Promise<Omit<GitHubPRStack, 'position'> | null>>()

function stackCacheKey(
  repository: GitHubApiRepository,
  stackNumber: number,
  executionScope: string,
  execution: GitHubRepoExecOptions
): string {
  return `${executionScope}\0${githubReadExecutionScope(execution)}\0${githubRepoIdentityKey(repository)}:${stackNumber}`
}

function pruneStackCache(now = Date.now()): void {
  for (const [key, cached] of stackDetailsCache) {
    if (cached.expiresAt <= now) {
      stackDetailsCache.delete(key)
    }
  }
  while (stackDetailsCache.size > STACK_CACHE_MAX_ENTRIES) {
    const oldestKey = stackDetailsCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    stackDetailsCache.delete(oldestKey)
  }
}

function mapStackPRState(value: unknown, isDraft: unknown): PRState {
  if (value === 'MERGED') {
    return 'merged'
  }
  if (value === 'CLOSED') {
    return 'closed'
  }
  return isDraft === true ? 'draft' : 'open'
}

function mapStackCheckStatus(value: unknown): CheckStatus {
  if (value === 'SUCCESS') {
    return 'success'
  }
  if (value === 'FAILURE' || value === 'ERROR') {
    return 'failure'
  }
  if (value === 'PENDING' || value === 'EXPECTED') {
    return 'pending'
  }
  return 'neutral'
}

function mapStackMergeable(value: unknown): PRMergeableState {
  return value === 'MERGEABLE' || value === 'CONFLICTING' ? value : 'UNKNOWN'
}

function mapReviewDecision(value: unknown): PRReviewDecision | null | undefined {
  if (value === null) {
    return null
  }
  if (value === 'APPROVED' || value === 'CHANGES_REQUESTED' || value === 'REVIEW_REQUIRED') {
    return value
  }
  return undefined
}

/** Fork (BAD-2265): a required check that never reported keeps an open entry pending. */
function forkStackCheckStatus(
  pr: NonNullable<GraphQLStackEntry['pullRequest']>,
  required: readonly string[]
): CheckStatus {
  const status = mapStackCheckStatus(pr.statusCheckRollup?.state)
  const contexts = pr.statusCheckRollup?.contexts
  if (
    status === 'failure' ||
    mapStackPRState(pr.state, pr.isDraft) !== 'open' ||
    contexts?.pageInfo?.hasNextPage === true
  ) {
    return status
  }
  const mergeState = typeof pr.mergeStateStatus === 'string' ? pr.mergeStateStatus : null
  return forkUnreportedChecks(required, contexts?.nodes ?? [], mergeState).length > 0
    ? 'pending'
    : status
}

function mapStackEntry(
  entry: GraphQLStackEntry,
  required: readonly string[]
): GitHubPRStackEntry | null {
  const pr = entry.pullRequest
  if (
    typeof entry.position !== 'number' ||
    typeof pr?.number !== 'number' ||
    typeof pr.title !== 'string' ||
    typeof pr.url !== 'string'
  ) {
    return null
  }
  const reviewDecision = mapReviewDecision(pr.reviewDecision)
  return {
    position: entry.position,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    ...(typeof pr.updatedAt === 'string' ? { updatedAt: pr.updatedAt } : {}),
    state: mapStackPRState(pr.state, pr.isDraft),
    checksStatus: forkStackCheckStatus(pr, required),
    mergeable: mapStackMergeable(pr.mergeable),
    ...(reviewDecision !== undefined ? { reviewDecision } : {}),
    ...(typeof pr.mergeStateStatus === 'string' ? { mergeStateStatus: pr.mergeStateStatus } : {}),
    ...(typeof pr.headRefName === 'string' ? { headRefName: pr.headRefName } : {}),
    ...(typeof pr.headRefOid === 'string' ? { headSha: pr.headRefOid } : {})
  }
}

function parseStackDetails(
  response: GraphQLStackResponse,
  expectedStackNumber: number,
  fallbackBaseRefName: string,
  fallbackSize: number,
  required: readonly string[]
): Omit<GitHubPRStack, 'position'> | null {
  const stack = response.data?.repository?.pullRequest?.stack
  if (!stack || stack.number !== expectedStackNumber) {
    return null
  }
  const entries = (stack.entries?.nodes ?? [])
    .flatMap((entry) => (entry ? [mapStackEntry(entry, required)] : []))
    .filter((entry): entry is GitHubPRStackEntry => entry !== null)
    .sort((a, b) => a.position - b.position)
  return {
    number: expectedStackNumber,
    size: typeof stack.size === 'number' ? stack.size : fallbackSize,
    baseRefName: typeof stack.baseRefName === 'string' ? stack.baseRefName : fallbackBaseRefName,
    ...(entries.length > 0 ? { entries } : {})
  }
}

const STACK_DETAILS_QUERY = `
query($owner: String!, $repo: String!, $pr: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      stack {
        number
        size
        baseRefName
        entries(first: 100) {
          nodes {
            position
            pullRequest {
              number
              title
              url
              updatedAt
              state
              isDraft
              headRefName
              headRefOid
              mergeable
              reviewDecision
              mergeStateStatus
              statusCheckRollup {
                state
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes { ... on CheckRun { name } ... on StatusContext { context } }
                }
              }
            }
          }
        }
      }
    }
  }
}`

async function fetchStackDetails(
  repository: GitHubApiRepository,
  prNumber: number,
  summary: GitHubPRStack,
  ghOptions: GitHubRepoExecOptions,
  executionScope: string
): Promise<Omit<GitHubPRStack, 'position'> | null> {
  if (repositoryRateLimitGuard(repository, 'graphql', ghOptions).blocked) {
    return null
  }
  noteRepositoryRateLimitSpend(repository, 'graphql', 1, ghOptions)
  // The panel reads the same base branch's rules, so this is its kept answer or its read in flight.
  const rules = detectRepositoryMergeMetadata(
    repository,
    summary.baseRefName,
    ghOptions,
    executionScope
  ).catch(() => undefined)
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      'graphql',
      '-f',
      `query=${STACK_DETAILS_QUERY}`,
      '-f',
      `owner=${repository.owner}`,
      '-f',
      `repo=${repository.repo}`,
      '-F',
      `pr=${prNumber}`
    ],
    ghOptions
  )
  return parseStackDetails(
    JSON.parse(stdout) as GraphQLStackResponse,
    summary.number,
    summary.baseRefName,
    summary.size,
    (await rules)?.forkRequiredChecks ?? []
  )
}

export async function hydrateGitHubPRStack(
  repository: GitHubApiRepository,
  prNumber: number,
  summary: GitHubPRStack,
  ghOptions: GitHubRepoExecOptions,
  prUpdatedAt?: string,
  executionScope = 'local:host'
): Promise<GitHubPRStack> {
  const execution = { ...ghOptions, ...githubHostExecOptions(repository) }
  const key = stackCacheKey(repository, summary.number, executionScope, execution)
  const now = Date.now()
  pruneStackCache(now)
  const cached = stackDetailsCache.get(key)
  const cachedPRUpdatedAt = cached?.value?.entries?.find(
    (entry) => entry.number === prNumber
  )?.updatedAt
  const cachedMatchesPR = !prUpdatedAt || !cachedPRUpdatedAt || cachedPRUpdatedAt === prUpdatedAt
  if (cached && cached.expiresAt > now && cachedMatchesPR) {
    return cached.value
      ? { ...cached.value, position: summary.position, baseSha: summary.baseSha }
      : summary
  }
  const existing = stackDetailsInFlight.get(key)
  if (existing) {
    const value = await existing
    return value ? { ...value, position: summary.position, baseSha: summary.baseSha } : summary
  }
  const request = fetchStackDetails(repository, prNumber, summary, execution, executionScope).catch(
    () => null
  )
  stackDetailsInFlight.set(key, request)
  try {
    const value = await request
    stackDetailsCache.delete(key)
    stackDetailsCache.set(key, { value, expiresAt: Date.now() + STACK_CACHE_TTL_MS })
    pruneStackCache()
    return value ? { ...value, position: summary.position, baseSha: summary.baseSha } : summary
  } finally {
    if (stackDetailsInFlight.get(key) === request) {
      stackDetailsInFlight.delete(key)
    }
  }
}
