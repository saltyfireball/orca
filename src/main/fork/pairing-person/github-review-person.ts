// BAD-2102 (FORK.md "Owner-only actions"): upstream's github.submitPRReview posts a review with the
// owner's GitHub login, an approval among them, and an approval can be what a protected branch waits
// for. No orca command sends it (the app's pull request page does, over IPC or a paired window's
// pairing), so the orca CLI's transport sending it is an agent speaking the RPC by hand: it waits for
// a person in the app, and a host with no window refuses.
// BAD-2123: the same for upstream's github.mergePR, github.setPRAutoMerge and gitlab.mergeMR, which
// merge with the owner's login and which no orca command calls either.
import type { GitHubPRReviewEvent } from '../../../shared/github/pull-requests/pr-review-submission'
import { PERSON_ASK_HIDDEN_CHARACTERS } from '../../../shared/fork/pairing-person-ask-text'
import { forkHoldByHandMethods, type ByHandHold } from './rpc-by-hand-person'

type ReviewParams = {
  repo: string
  prNumber: number
  prRepo?: { owner: string; repo: string } | null
  reviewEvent: GitHubPRReviewEvent
  body: string
}

const VERDICT: Record<GitHubPRReviewEvent, string> = {
  APPROVE: 'Approve',
  REQUEST_CHANGES: 'Request changes on',
  COMMENT: 'Post a review comment on'
}

type MergeMethod = 'merge' | 'squash' | 'rebase'
type MergeParams = Pick<ReviewParams, 'repo' | 'prNumber' | 'prRepo'> & { method?: MergeMethod }
type AutoMergeParams = MergeParams & { enabled: boolean }
type MergeMrParams = {
  repo: string
  iid: number
  method?: MergeMethod
  projectRef?: { host: string; path: string } | null
}

/** The repository as the question names it: one the call chose, so no hidden character passes. */
function place(where: string): string {
  return where.replace(PERSON_ASK_HIDDEN_CHARACTERS, ' ').slice(0, 200)
}

function pullRequest({ repo, prNumber, prRepo }: MergeParams): string {
  const where = prRepo ? `${prRepo.owner}/${prRepo.repo}` : `project ${repo}`
  return `pull request #${prNumber} of ${place(where)}`
}

function by(method: MergeMethod | undefined): string {
  return method ? ` (${method})` : ''
}

function reviewDetail(params: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC parsed SubmitPrReview before the handler.
  const review = params as ReviewParams
  const text = review.body.replace(PERSON_ASK_HIDDEN_CHARACTERS, ' ').trim().slice(0, 200)
  return `${VERDICT[review.reviewEvent]} ${pullRequest(review)} as your GitHub login${text ? `, saying: ${text}` : ''}.`
}

const GITHUB_HOLDS: Readonly<Record<string, ByHandHold>> = {
  'github.submitPRReview': { action: 'github-review', detail: reviewDetail },
  'github.mergePR': {
    action: 'pr-merge',
    detail: (params) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC parsed MergePr before the handler.
      const merge = params as MergeParams
      return `Merge ${pullRequest(merge)}${by(merge.method)} as your GitHub login.`
    }
  },
  'github.setPRAutoMerge': {
    action: 'pr-merge',
    detail: (params) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC parsed SetPrAutoMerge before the handler.
      const merge = params as AutoMergeParams
      return merge.enabled
        ? `Turn on auto-merge${by(merge.method)} for ${pullRequest(merge)} as your GitHub login: GitHub merges it once its checks pass.`
        : `Turn off auto-merge for ${pullRequest(merge)} as your GitHub login.`
    }
  }
}

const GITLAB_HOLDS: Readonly<Record<string, ByHandHold>> = {
  'gitlab.mergeMR': {
    action: 'pr-merge',
    detail: (params) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC parsed MergeMr before the handler.
      const { repo, iid, method, projectRef } = params as MergeMrParams
      const where = projectRef ? `${projectRef.host}/${projectRef.path}` : `project ${repo}`
      return `Merge merge request !${iid} of ${place(where)}${by(method)} as your GitLab login.`
    }
  }
}

/** Hook in github.ts: a review, a merge and auto-merge ask a person first when an agent calls them. */
export function forkHoldGithubReview<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'github', GITHUB_HOLDS)
}

/** Hook in gitlab.ts (BAD-2123): gitlab.mergeMR asks a person first when an agent calls it. */
export function forkHoldGitlabMerge<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'gitlab', GITLAB_HOLDS)
}
