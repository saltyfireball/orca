// Fork hooks for worktree-removal.ts (BAD-677, BAD-2007). That upstream file sits at max-lines, so its
// lock check and the fork's snapshot after it are one call, in the order they ran there.
import { assertWorktreeUnlockedForRemoval } from '../../../shared/worktree/removal/removal'
import { forkRefuseMountsBelow } from '../worktree-mount-stop/worktree-mount-stop'
import { forkSnapshotBeforeWorktreeRemoval } from './worktree-snapshot-service'

export async function forkUnlockedThenSnapshot(
  removedWorktree: Parameters<typeof assertWorktreeUnlockedForRemoval>[0] | null,
  repoPath: string,
  worktreePath: string,
  force: boolean,
  options: Parameters<typeof forkSnapshotBeforeWorktreeRemoval>[3]
): Promise<void> {
  // Upstream: enforce locks even for callers that bypass IPC/runtime preflight.
  assertWorktreeUnlockedForRemoval(removedWorktree ?? undefined)
  // BAD-677: keep a recoverable copy of uncommitted, untracked and unpushed work first.
  await forkSnapshotBeforeWorktreeRemoval(repoPath, worktreePath, force, options)
}

/** Upstream's in-slot check, then (BAD-2007) refuse when a disk or bind mount sits inside the checkout,
 *  read in the distro when the project runs in WSL (BAD-2082). */
export async function forkBeforeCheckoutDelete(
  worktreePath: string,
  options: { wslDistro?: string; beforeCheckoutDelete?: () => Promise<void> }
): Promise<void> {
  await options.beforeCheckoutDelete?.()
  await forkRefuseMountsBelow(worktreePath, undefined, options.wslDistro)
}
