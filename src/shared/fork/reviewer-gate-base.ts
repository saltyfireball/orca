// Reviewer gate (BAD-1529, FORK.md): what the review covers, from the ref the branch was made from.

/** The merge base of the head with the ref Orca created the branch from. */
export type ReviewBase = { ref: string; sha: string }
export type ReviewScope = { base?: ReviewBase | null }

/** A branch or remote-tracking name safe as one shell word and inside the prompt. */
export const BASE_REF_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u
const SHA_PATTERN = /^[0-9a-f]{7,64}$/u
/** How many `git checkout` hops back the gate follows to a branch with a base record. */
const MAX_CHECKOUT_HOPS = 8

/** What the checkout says about where its branch came from; every field may be empty. */
export type ReviewBaseClues = {
  /** The checked-out branch, null when HEAD is detached. */
  branch: string | null
  /** `git config --get-regexp "^branch\..*\.base$"`: Orca's record of each branch's base. */
  records: string
  /** `git reflog --format=%gs HEAD`, newest first. */
  reflog: string
  /** The project's base ref setting (Repo.worktreeBaseRef). */
  repoBaseRef?: string | null
  /** `git rev-parse --abbrev-ref @{upstream}` of the branch. */
  upstream?: string | null
  /** `git symbolic-ref --short refs/remotes/origin/HEAD`, the default remote's default branch. */
  remoteHead?: string | null
}

function refName(raw: string | null | undefined): string | null {
  const ref = (raw ?? '').trim().replace(/^refs\/(?:remotes|heads)\//u, '')
  return ref && BASE_REF_PATTERN.test(ref) ? ref : null
}

function baseRecords(output: string): Map<string, string> {
  const records = new Map<string, string>()
  for (const line of output.replace(/\r\n?/gu, '\n').split('\n')) {
    const space = line.indexOf(' ')
    const key = space === -1 ? '' : line.slice(0, space)
    if (key.startsWith('branch.') && key.endsWith('.base')) {
      records.set(key.slice('branch.'.length, -'.base'.length), line.slice(space + 1).trim())
    }
  }
  return records
}

/** The branch `branch` was last checked out from (`git checkout -b new` from it), if any. */
function checkedOutFrom(reflog: string[], branch: string): string | null {
  const suffix = ` to ${branch}`
  for (const subject of reflog) {
    if (subject.startsWith('checkout: moving from ') && subject.endsWith(suffix)) {
      const from = subject.slice('checkout: moving from '.length, -suffix.length)
      return from && from !== branch ? from : null
    }
  }
  return null
}

/** The base record of the branch, or of the branch it was made from by a checkout in this tree. */
function recordedBase(clues: ReviewBaseClues): string | null {
  if (!clues.branch) {
    return null
  }
  const records = baseRecords(clues.records)
  const reflog = clues.reflog.replace(/\r\n?/gu, '\n').split('\n')
  const seen = new Set<string>()
  let branch: string | null = clues.branch
  while (branch && !seen.has(branch) && seen.size < MAX_CHECKOUT_HOPS) {
    seen.add(branch)
    const record = refName(records.get(branch))
    if (record) {
      return record
    }
    branch = checkedOutFrom(reflog, branch)
  }
  return null
}

/**
 * The refs to take the review's merge base with, best first: Orca's record of what the branch (or
 * the branch a worker made it from) was created from, the project's base ref setting, the
 * branch's upstream when it is not the branch's own push target, then the default remote's HEAD.
 * In a fork whose origin is upstream, only the last is upstream's main (BAD-1529).
 */
export function reviewBaseCandidates(clues: ReviewBaseClues): string[] {
  const upstream = refName(clues.upstream)
  // A branch pushed under its own name tracks itself; its merge base is the last push, not a base.
  const ownPush =
    upstream && clues.branch && upstream.slice(upstream.indexOf('/') + 1) === clues.branch
  const candidates = [
    recordedBase(clues),
    refName(clues.repoBaseRef),
    ownPush ? null : upstream,
    refName(clues.remoteHead)
  ]
  return [...new Set(candidates.filter((ref): ref is string => ref !== null))]
}

/** The prompt's scope. Without a base the reviewer guesses one. */
export function reviewScopeText(base: ReviewBase | null | undefined): string {
  if (!base) {
    return 'every change on this branch compared with its merge base with the default branch (try origin/main, then origin/master, then main), plus any uncommitted changes.'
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
