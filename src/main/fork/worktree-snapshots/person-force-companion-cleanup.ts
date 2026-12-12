// Fork (BAD-1544, FORK.md "Worktree snapshots"): the window's delete is a person's force, so a
// failed companion snapshot warns instead of stopping it. execute-worktree-removal.ts sits at
// max-lines, so it imports its companion cleanup from here, with `forkPersonForce` set, and its
// call stays upstream's.
import {
  assertStoredWorktreeCompanionsClean,
  cleanupStoredWorktreeCompanions as cleanupCompanions
} from '../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'

export { assertStoredWorktreeCompanionsClean }

/** Upstream's cleanup with `forkPersonForce` on. */
export function cleanupStoredWorktreeCompanions(
  ...[store, worktreeId, anchorCheckoutPath, options]: Parameters<typeof cleanupCompanions>
): Promise<void> {
  return cleanupCompanions(store, worktreeId, anchorCheckoutPath, {
    ...options,
    forkPersonForce: true
  })
}
