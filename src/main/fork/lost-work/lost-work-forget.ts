// BAD-2101: Forget on a worktree whose folder is gone drops that worktree's record and no other.
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import { removeMissingWorktreeRegistration } from '../../git/worktrees/removal/missing-worktree-registration-removal'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import { missingPathDrive, type MissingDriveIo } from './lost-work-missing-drive'

export async function forgetMissingWorktree(
  repoPath: string,
  worktree: GitWorktreeInfo,
  options: {
    confirmedMissingDrive: boolean
    mountIo?: MissingDriveIo
    gitOptions?: GitWorktreeExecOptions
  }
): Promise<void> {
  const { state } = await checkWorktreeFolder(worktree.path)
  if (state === 'present') {
    throw new Error('The worktree folder still exists. Delete the worktree instead.')
  }
  if (state === 'unreadable') {
    throw new Error(
      'The worktree folder could not be read, so it may still exist. Nothing was forgotten.'
    )
  }
  if (worktree.locked) {
    throw new Error('Git has this worktree locked. Unlock it with git first.')
  }
  const drive = await missingPathDrive(worktree.path, options.mountIo)
  if (drive && !options.confirmedMissingDrive) {
    const why =
      drive.state === 'not-mounted'
        ? `Nothing is mounted at ${drive.path}`
        : `Orca could not tell whether a drive is mounted at ${drive.path}`
    throw new Error(
      `${why}, so this worktree may only be on a drive that is not connected. Connect it and scan again, or scan again and confirm to forget the worktree.`
    )
  }
  // `git worktree prune` forgets every worktree whose folder is missing, and `git worktree remove`
  // deletes the folder if its drive comes back meanwhile. This drops one record and no files.
  await removeMissingWorktreeRegistration(repoPath, worktree.path, options.gitOptions)
}
