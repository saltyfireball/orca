// BAD-2101: Forget on a worktree whose folder is gone drops that worktree's record and no other.
import { join } from 'node:path'
import { readGitAdminFile } from '../../../shared/git/metadata/git-common-directory'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { preserveDetachedHeadAfterWorktreeRemoval } from '../../git/worktrees/removal/detached-worktree-head-preservation'
import { checkWorktreeFolder } from '../../git/worktrees/removal/worktree-git-file-link'
import { removeMissingWorktreeRegistration } from '../../git/worktrees/removal/missing-worktree-registration-removal'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import { countUnbranchedCommits, type LostWorkGit } from './lost-work-git'
import { missingPathDrive, type MissingDriveIo } from './lost-work-missing-drive'

/** A detached HEAD is the only thing holding its commits: put them on a branch, or throw. */
async function keepDetachedCommits(
  git: LostWorkGit,
  repoPath: string,
  worktree: GitWorktreeInfo,
  recordDir: string,
  gitOptions: GitWorktreeExecOptions
): Promise<void> {
  const recorded = (await readGitAdminFile(join(recordDir, 'HEAD')))?.trim()
  const head = recorded || (worktree.branch ? '' : worktree.head)
  if (!isFullGitObjectId(head) || /^0+$/.test(head)) {
    return
  }
  // A count that fails still saves: an extra branch beats losing the commits.
  if ((await countUnbranchedCommits(git, repoPath, head)) === 0) {
    return
  }
  const saved = await preserveDetachedHeadAfterWorktreeRemoval(
    repoPath,
    worktree.path,
    { head },
    gitOptions,
    true
  )
  if (saved.unsavedDetachedHead) {
    throw new Error(
      `This worktree has commits on no branch and Orca could not save them, so nothing was forgotten. Save them with: git branch <name> ${head}`
    )
  }
}

export async function forgetMissingWorktree(
  repoPath: string,
  worktree: GitWorktreeInfo,
  options: {
    git: LostWorkGit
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
  const gitOptions = options.gitOptions ?? {}
  await removeMissingWorktreeRegistration(repoPath, worktree.path, {
    ...gitOptions,
    beforeDisposeStaged: (recordDir) =>
      keepDetachedCommits(options.git, repoPath, worktree, recordDir, gitOptions)
  })
}
