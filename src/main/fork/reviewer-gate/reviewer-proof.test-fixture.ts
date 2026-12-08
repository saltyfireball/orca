// Reviewer gate (BAD-1548): what a stand-in reviewer writes as proof that it read the change, as a
// real reviewer does: the head commit and the count of files `git diff --name-only <base>` lists,
// the base read from the prompt. Shell text with no single quote, so it fits inside sh -c '...'.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** A shell function `proof PROMPT` that prints the REVIEWED line for this checkout. */
export const REVIEW_PROOF_SH =
  'proof() { base=$(printf %s "$1" | sed -n "s/.*git diff --name-only \\([0-9a-f]*\\) lists.*/\\1/p"); if [ -n "$base" ]; then n=$(git diff --name-only "$base" | wc -l); else n=0; fi; echo REVIEWED: $(git rev-parse HEAD) FILES $n; }'

/** A reviewer command line for settings that reads nothing else and passes with its proof. */
export const CLEAN_REVIEWER_COMMAND = `sh -c '${REVIEW_PROOF_SH}; proof "$1"; echo VERDICT: CLEAN' reviewer {prompt}`

/** Both reviewer settings set to the clean reviewer above. */
export const CLEAN_REVIEWER_SETTINGS = {
  forkReviewerClaudeCommand: CLEAN_REVIEWER_COMMAND,
  forkReviewerCodexCommand: CLEAN_REVIEWER_COMMAND
}

/**
 * BAD-1589: every review needs a base. Commits one more change in the checkout and returns Orca's
 * record of the commit before it, as a workspace Orca created there would carry.
 */
export function commitPastRecordedBase(cwd: string): { ref: string; sha: string } {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
  const sha = git('rev-parse', 'HEAD')
  writeFileSync(join(cwd, 'work.txt'), 'work\n')
  git('add', 'work.txt')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'work'
  )
  return { ref: 'main', sha }
}
