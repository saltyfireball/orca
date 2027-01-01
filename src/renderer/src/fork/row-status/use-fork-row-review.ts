// SLRM-2390 (FORK.md "Row status"): the pull request an agent row shows, read the way its
// workspace card reads it: the same two cache entries, so the row follows the stock PR watcher
// and never polls on its own.
import { useMemo } from 'react'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import {
  deriveWorktreeCardPrDisplay,
  getWorktreeReviewCacheKeys
} from '@/components/sidebar/workspace-card/review/worktree-card-pr-derivation'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import type { Repo } from '../../../../shared/repository/repo-types'

/** The workspace's review (null when it has none or `enabled` is false) and its project. */
export function useForkRowReview(
  worktreeId: string,
  enabled: boolean
): { review: WorktreeCardPrDisplay | null; repo: Repo | undefined } {
  const worktree = useAppStoreFieldsWhen(
    enabled,
    ['repos', 'worktreesByRepo', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    (s) => findWorktreeById(s, worktreeId),
    null
  )
  const repo = useAppStoreKey('repos', (value) =>
    worktree ? value.find((candidate) => candidate.id === worktree.repoId) : undefined
  )
  const settings = useAppStoreKey('settings', (value) => (worktree ? value : null))
  const keys = useMemo(
    () => (worktree ? getWorktreeReviewCacheKeys(worktree, repo, settings) : null),
    [worktree, repo, settings]
  )
  const hostedReviewEntry = useAppStoreKey('hostedReviewCache', (value) =>
    keys?.hostedReviewCacheKey ? value[keys.hostedReviewCacheKey] : undefined
  )
  const prCacheEntry = useAppStoreKey('prCache', (value) =>
    keys?.prCacheKey ? value?.[keys.prCacheKey] : undefined
  )
  const review = useMemo(
    () =>
      worktree
        ? deriveWorktreeCardPrDisplay(worktree, hostedReviewEntry, prCacheEntry).prDisplay
        : null,
    [worktree, hostedReviewEntry, prCacheEntry]
  )
  return { review, repo }
}
