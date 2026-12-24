// BAD-2102 (FORK.md "Owner-only actions"): upstream's github.submitPRReview posts a review with the
// owner's GitHub login, an approval among them, and an approval can be what a protected branch waits
// for. No orca command sends it (the app's pull request page does, over IPC or a paired window's
// pairing), so the orca CLI's transport sending it is an agent speaking the RPC by hand: it waits for
// a person in the app, and a host with no window refuses.
import type { GitHubPRReviewEvent } from '../../../shared/github/pull-requests/pr-review-submission'
import { PERSON_ASK_HIDDEN_CHARACTERS } from '../../../shared/fork/pairing-person-ask-text'
import { forkHoldByHandMethods } from './rpc-by-hand-person'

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

function detail(params: unknown): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the RPC parsed SubmitPrReview before the handler.
  const { repo, prNumber, prRepo, reviewEvent, body } = params as ReviewParams
  const where = prRepo ? `${prRepo.owner}/${prRepo.repo}` : `project ${repo}`
  const text = body.replace(PERSON_ASK_HIDDEN_CHARACTERS, ' ').trim().slice(0, 200)
  return `${VERDICT[reviewEvent]} pull request #${prNumber} of ${where.slice(0, 200)} as your GitHub login${text ? `, saying: ${text}` : ''}.`
}

/** Hook in github.ts: github.submitPRReview asks a person first when an agent calls it. */
export function forkHoldGithubReview<M extends readonly object[]>(methods: M): M[number][] {
  return forkHoldByHandMethods(methods, 'github', {
    'github.submitPRReview': { action: 'github-review', detail }
  })
}
