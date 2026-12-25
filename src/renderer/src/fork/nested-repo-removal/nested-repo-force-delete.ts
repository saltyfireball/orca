// BAD-2120: Force Delete goes past repositories inside a workspace only once this window showed the
// refusal naming them, so an "always force" setting or a first click still gets the names. Kept
// apart from the delete state, which a retry clears before it asks.
import type { WorktreeForceDeleteReason } from '../../../../shared/worktree/removal/removal'
import type { RemoveWorktreeOptions } from '@/store/slices/worktrees/teardown/worktree-removal-options'

const shown = new Set<string>()

export function noteNestedReposShown(
  deleteStateKey: string,
  reason: WorktreeForceDeleteReason | null
): void {
  if (reason === 'nested-repos') {
    shown.add(deleteStateKey)
  }
}

export function withNestedReposSeen(
  deleteStateKey: string,
  options: RemoveWorktreeOptions | undefined
): RemoveWorktreeOptions | undefined {
  return shown.delete(deleteStateKey) && options?.allowUnverifiedPtyStop === true
    ? { ...options, forkDeleteNestedRepos: true }
    : options
}
