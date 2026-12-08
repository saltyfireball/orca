// Reviewer gate (BAD-1529, FORK.md): what the review covers, from the ref the branch was made from.

/** The merge base of the head with the ref Orca created the branch from. */
export type ReviewBase = { ref: string; sha: string }
export type ReviewScope = { base?: ReviewBase | null }

/** A branch or remote-tracking name safe as one shell word and inside the prompt. */
export const BASE_REF_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u
const SHA_PATTERN = /^[0-9a-f]{7,64}$/u

/** What names a base, from Orca's own records and the remote's default; never the checkout's config. */
export type ReviewBaseClues = {
  /** The project's base ref setting (Repo.worktreeBaseRef). */
  repoBaseRef?: string | null
  /** `git symbolic-ref --short refs/remotes/origin/HEAD`, the default remote's default branch. */
  remoteHead?: string | null
}

export function refName(raw: string | null | undefined): string | null {
  const ref = (raw ?? '').trim().replace(/^refs\/(?:remotes|heads)\//u, '')
  return ref && BASE_REF_PATTERN.test(ref) && ref !== 'HEAD' ? ref : null
}

/**
 * The refs to take the review's merge base with when Orca has no record of the commit it created
 * the branch from (BAD-1547): the project's base ref setting, then the default remote's HEAD. The
 * branch's base config, the HEAD reflog and its upstream are the checkout's own, which the agent
 * under review can write, so none of them is read (they were, BAD-1529).
 */
export function reviewBaseCandidates(clues: ReviewBaseClues): string[] {
  const candidates = [refName(clues.repoBaseRef), refName(clues.remoteHead)]
  return [...new Set(candidates.filter((ref): ref is string => ref !== null))]
}

/**
 * BAD-1547: why a base cannot bound the review, or null. A base that is the head leaves no commits
 * to review. From Orca's own record that only means the work is not committed yet, and the
 * uncommitted changes (tracked or untracked) are still the scope unless there are none; from a ref
 * in the checkout (which the worker can move onto its head) it is always refused.
 */
export function reviewBaseProblem(input: {
  base: ReviewBase
  headSha: string
  recorded: boolean
  /** True when the checkout has no uncommitted change at all, untracked files included. */
  clean: boolean
}): string | null {
  const { base, headSha } = input
  if (base.sha !== headSha || (input.recorded && !input.clean)) {
    return null
  }
  return `the review base (${base.ref}) resolves to the head commit ${headSha.slice(0, 12)} itself${input.recorded ? ' and nothing has changed since' : ''}, so the review would cover nothing; Orca does not review an empty scope`
}

/**
 * The prompt's scope. BAD-1589: a review with no base never runs (it is an error), so the reviewer
 * is never asked to pick one; a prompt built without a base says only that there is none.
 */
export function reviewScopeText(base: ReviewBase | null | undefined): string {
  if (!base) {
    return 'nothing: Orca gave no base for this review. Do not choose one; say that the review has no base and end with VERDICT: FINDINGS 1.'
  }
  if (!SHA_PATTERN.test(base.sha) || !BASE_REF_PATTERN.test(base.ref)) {
    throw new Error('The review base is not a commit id and branch name.')
  }
  return `every change since commit ${base.sha} (its merge base with ${base.ref}, the branch it was created from), as git diff ${base.sha} shows, plus any uncommitted changes. Changes before that commit are not part of this work.`
}

/** The prompt's words for the changed-file count the reviewer reports as proof (BAD-1548). */
export function reviewProofText(base: ReviewBase | null | undefined): string {
  return base && SHA_PATTERN.test(base.sha)
    ? `the number of files git diff --name-only ${base.sha} lists`
    : 'the number of changed files you reviewed'
}
