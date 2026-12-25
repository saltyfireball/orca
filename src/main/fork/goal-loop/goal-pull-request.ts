// Goal loop (BAD-2121, FORK.md "Goal loop"): whether the pull request of a goal's workspace is what
// the goal waits for. It listens to the stock pull request reads (every surface's, the CI-line
// watcher's too) and, only while a goal has a known open pull request, queues a watch read in the
// stock queue, which paces, budgets and joins it with the other reads of that pull request. A
// workspace with no known pull request asks GitHub nothing.
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type { GoalPullRequest } from '../../../shared/fork/goal-loop'
import {
  prKeyOf,
  prWatchCandidate,
  type PRWatchWorkspace
} from '../../github/pr-watch/pr-watch-types'
import {
  prWatchPlanDueAt,
  prWatchReadPlan,
  type PRWatchJob
} from '../../github/pull-requests/refresh/pr-refresh-watch-jobs'
import type { GoalPullRequestRead, GoalPullRequestWait } from './goal-wait'

/** After a push GitHub needs a moment to show the new head and its first checks. */
export const GOAL_PR_SETTLE_MS = 2 * 60_000
const SETTLE_READ_MS = 30_000
const ERROR_RETRY_MS = 2 * 60_000
const LOST_READ_MS = 60_000
const MAX_CHECKOUTS = 500

export type GoalPullRequestDeps = {
  now: () => number
  /** The goal's checkout on this computer and the pull request Orca has cached for its branch. */
  checkout: (
    worktreeId: string
  ) => Promise<{ workspace: PRWatchWorkspace; cached: PRInfo | null } | null>
  git: (workspace: PRWatchWorkspace, args: string[]) => Promise<string>
  read: (job: PRWatchJob, candidate: GitHubPRRefreshCandidate) => void
}

type Seen = {
  outcome: PRRefreshOutcome | null
  /** Zero when the pull request is only known from the cache. */
  fetchedAt: number
  erroredAt: number
  askedAt: number
  /** The pushed commit as found for this turn end, so a long wait does not run git each sweep. */
  pushed?: { idleSince: number; prHead: string; head: string }
}

const checkoutKey = (at: { repoId: string; branch: string }): string =>
  `${at.repoId}\0${at.branch.replace(/^refs\/heads\//u, '')}`

const isOpen = (pr: PRInfo): boolean => pr.state === 'open' || pr.state === 'draft'

export function createGoalPullRequests(deps: GoalPullRequestDeps) {
  const seen = new Map<string, Seen>()

  const seenAt = (key: string): Seen => {
    const entry = seen.get(key) ?? { outcome: null, fetchedAt: 0, erroredAt: 0, askedAt: 0 }
    seen.delete(key)
    seen.set(key, entry)
    const oldest = seen.keys().next().value
    if (seen.size > MAX_CHECKOUTS && oldest !== undefined) {
      seen.delete(oldest)
    }
    return entry
  }

  function observe(candidate: GitHubPRRefreshCandidate, outcome: PRRefreshOutcome): void {
    const entry = seenAt(checkoutKey(candidate))
    if (outcome.kind === 'upstream-error') {
      entry.erroredAt = deps.now()
    } else if (outcome.fetchedAt >= entry.fetchedAt) {
      entry.outcome = outcome
      entry.fetchedAt = outcome.fetchedAt
    }
  }

  function askAt(
    dueAt: number,
    entry: Seen,
    pr: GoalPullRequest,
    workspace: PRWatchWorkspace
  ): void {
    const now = deps.now()
    const answeredAt = Math.max(entry.fetchedAt, entry.erroredAt)
    if (
      now < dueAt ||
      (entry.erroredAt > entry.fetchedAt && now - entry.erroredAt < ERROR_RETRY_MS) ||
      (entry.askedAt > answeredAt && now - entry.askedAt < LOST_READ_MS)
    ) {
      return
    }
    entry.askedAt = now
    deps.read({ prKey: pr.key }, prWatchCandidate(workspace, pr.number))
  }

  /** The commit checked out, when everything the agent did is committed and pushed; else null. */
  async function pushedHead(workspace: PRWatchWorkspace, prHead: string): Promise<string | null> {
    try {
      if ((await deps.git(workspace, ['status', '--porcelain', '--untracked-files=no'])).trim()) {
        return null
      }
      const head = (await deps.git(workspace, ['rev-parse', 'HEAD'])).trim()
      return head === prHead ||
        (await deps.git(workspace, ['branch', '-r', '--points-at', 'HEAD'])).trim()
        ? head
        : null
    } catch {
      return null
    }
  }

  const waitsFor: GoalPullRequestRead = async ({ worktreeId, idleSince, since, prior }) => {
    const checkout = worktreeId ? await deps.checkout(worktreeId).catch(() => null) : null
    if (!checkout || checkout.workspace.connectionId || !checkout.workspace.branch) {
      return null
    }
    const { workspace, cached } = checkout
    const entry = seenAt(checkoutKey(workspace))
    const info =
      entry.outcome === null ? cached : entry.outcome.kind === 'found' ? entry.outcome.pr : null
    const key = info && prKeyOf(info)
    const pr: GoalPullRequest | null = key
      ? { key, number: info.number, url: info.url }
      : entry.outcome === null
        ? (prior?.pr ?? null)
        : null
    if (!pr || (info && !isOpen(info))) {
      return null
    }
    const prHead = info?.headSha ?? ''
    const known = entry.pushed
    const head =
      prior?.idleSince === idleSince && known?.idleSince === idleSince && known.prHead === prHead
        ? known.head
        : await pushedHead(workspace, prHead)
    if (head === null) {
      return null
    }
    entry.pushed = { idleSince, prHead, head }
    const settling = deps.now() - since < GOAL_PR_SETTLE_MS
    if (entry.fetchedAt < idleSince || !info || !entry.outcome) {
      askAt(0, entry, pr, workspace)
      // Not read since the turn ended: what was seen before still holds, else only for a moment.
      const before = prior?.pr && prior.kind !== 'command' ? prior : null
      return before?.confirmed || settling
        ? {
            kind: before?.kind === 'review' ? 'review' : 'checks',
            pr,
            ...(before?.confirmed ? { confirmed: true } : {})
          }
        : null
    }
    const wait = pullRequestWait(info, head, settling)
    if (wait) {
      const plan = prWatchReadPlan(entry.outcome)
      const cadence = (plan && prWatchPlanDueAt(plan)) ?? 0
      const dueAt = wait.confirmed ? cadence : Math.min(cadence, entry.fetchedAt + SETTLE_READ_MS)
      askAt(dueAt, entry, pr, workspace)
    }
    return wait && { ...wait, pr }
  }

  return { observe, waitsFor }
}

/** What an open pull request, read after the turn ended, is waiting for at the pushed commit. */
export function pullRequestWait(
  pr: PRInfo,
  head: string,
  settling: boolean
): GoalPullRequestWait | null {
  // A conflict or a failed check is the agent's to fix now, whatever else still runs.
  if (pr.mergeable === 'CONFLICTING') {
    return null
  }
  if (pr.headSha !== head) {
    return settling ? { kind: 'checks' } : null
  }
  if (pr.checksStatus === 'failure' || (pr.checksSummary?.failed ?? 0) > 0) {
    return null
  }
  if (pr.checksStatus === 'pending') {
    return { kind: 'checks', confirmed: true }
  }
  const noChecks = pr.checksSummary ? pr.checksSummary.total === 0 : pr.checksStatus === 'neutral'
  if (noChecks && settling) {
    return { kind: 'checks' }
  }
  return pr.state === 'open' && pr.reviewDecision === 'REVIEW_REQUIRED'
    ? { kind: 'review', confirmed: true }
    : null
}
