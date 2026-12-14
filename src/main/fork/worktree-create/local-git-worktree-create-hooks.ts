// Fork hooks for upstream's runtime-local-git-worktree-create.ts, which sits at max-lines, so its
// fork lines come through one import (v1.4.309 merge):
// - BAD-1720: a create with the repository's programs off skips the prepared checkout;
// - SLRM-2270: on macOS, ignored folders (node_modules) are cloned from the project before setup.
import { forkCloneIgnoredFolders } from '../apfs-clone/apfs-clone-folders'

export { forkRepoProgramsOffActive } from '../repo-programs-off/repo-programs-off'

/** The create's clone of the project's ignored folders into its new worktree. */
export function cloneIgnoredFolders(args: {
  repo: { path: string }
  worktreePath: string
  localWorktreeGitOptions: Parameters<typeof forkCloneIgnoredFolders>[2]
}): ReturnType<typeof forkCloneIgnoredFolders> {
  return forkCloneIgnoredFolders(args.repo.path, args.worktreePath, args.localWorktreeGitOptions)
}
