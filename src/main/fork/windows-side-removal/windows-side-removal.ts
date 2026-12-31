// BAD-2328 (FORK.md "On Windows no worktree removal empties a junction's target"): Git for Windows 2.53
// can follow a junction inside a checkout it removes and empty the folder behind it. The workspace
// delete already uses Orca's own remover, which unlinks junctions; this is that remover for the side paths.
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { localGitRuntimeDistro } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { withGitCatFileBatchPoolSuspended } from '../../git/source-control/diffs/git-cat-file-batch-pool'
import { runWithGitReadCacheInvalidation } from '../../git/source-control/git-read-cache-invalidation'
import {
  bumpWorktreeScanGeneration,
  listWorktreeGraphSharedStrict
} from '../../git/worktrees/catalog/worktree-scan-cache'
import {
  needsWindowsWorktreeRegistrationRemoval,
  removeMissingWorktreeRegistration
} from '../../git/worktrees/removal/missing-worktree-registration-removal'
import {
  removeWindowsCheckout,
  usesNativeWindowsRemoval
} from '../../git/worktrees/removal/windows-worktree-removal'

/**
 * On native Windows removes the checkout as `git worktree remove [--force]` would, junctions unlinked
 * and never followed, then has Git forget it. False anywhere else: the caller runs git as before.
 */
export async function forkRemoveWindowsSideCheckout(
  repoPath: string,
  checkoutPath: string,
  force: boolean
): Promise<boolean> {
  const wslDistro = parseWslUncPath(repoPath)?.distro ?? localGitRuntimeDistro(repoPath)
  if (!usesNativeWindowsRemoval(checkoutPath, wslDistro ? { wslDistro } : {})) {
    return false
  }
  // Callers name a folder inside the repository or another worktree of it; the remover's proof needs its main one.
  const main = (await listWorktreeGraphSharedStrict(repoPath, {})).find((row) => row.isMainWorktree)
  const root = main?.path ?? repoPath
  try {
    await withGitCatFileBatchPoolSuspended(() =>
      runWithGitReadCacheInvalidation(async () => {
        const forgetSubmodules = await removeWindowsCheckout(root, checkoutPath, force, {})
        if (await needsWindowsWorktreeRegistrationRemoval(root, checkoutPath, {})) {
          await removeMissingWorktreeRegistration(root, checkoutPath, { force: forgetSubmodules })
        }
      })
    )
  } finally {
    bumpWorktreeScanGeneration(root)
  }
  return true
}
