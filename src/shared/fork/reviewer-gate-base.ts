// Reviewer gate (BAD-1529, FORK.md): what the review covers, from the ref the branch was made from.

/** The merge base of the head with the ref Orca created the branch from. */
export type ReviewBase = { ref: string; sha: string }
export type ReviewScope = { base?: ReviewBase | null }

/** A branch or remote-tracking name safe as one shell word and inside the prompt. */
export const BASE_REF_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u
const SHA_PATTERN = /^[0-9a-f]{7,64}$/u

/** The prompt's scope. Without a base (no branch.<name>.base record) the reviewer guesses one. */
export function reviewScopeText(base: ReviewBase | null | undefined): string {
  if (!base) {
    return 'every change on this branch compared with its merge base with the default branch (try origin/main, then origin/master, then main), plus any uncommitted changes.'
  }
  if (!SHA_PATTERN.test(base.sha) || !BASE_REF_PATTERN.test(base.ref)) {
    throw new Error('The review base is not a commit id and branch name.')
  }
  return `every change since commit ${base.sha} (its merge base with ${base.ref}, the branch it was created from), as git diff ${base.sha} shows, plus any uncommitted changes. Changes before that commit are not part of this work.`
}
