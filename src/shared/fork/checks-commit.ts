// BAD-2353 (FORK.md "Rerun and fix checks"): which commit a list of checks was read for, and whether a
// newer read shows the pull request moved on since a person looked at that list.
import { normalizePRCheckHeadSha } from '../github/checks/pr-check-head'
import type { PRCheckDetail } from '../github/checks/check-types'

export const FORK_NEWER_COMMIT_ERROR =
  'A newer commit was pushed to this pull request, so nothing was started. Look at its checks, then try again.'

/** The commit the list was read for; undefined when the host did not say. */
export function forkShownCommit(shown: readonly PRCheckDetail[]): string | undefined {
  return shown.find((check) => check.observedHeadSha)?.observedHeadSha
}

/** True when `now` belongs to another commit. A new commit has no checks at first, so an empty list counts. */
export function forkChecksMoved(
  shownHeadSha: string | undefined,
  now: readonly PRCheckDetail[]
): boolean {
  const shown = normalizePRCheckHeadSha(shownHeadSha)
  if (!shown) {
    return false
  }
  const current = forkShownCommit(now)
  return now.length === 0 || (current !== undefined && current !== shown)
}
