// BAD-2127: an unattended or forced removal keeps a checkout whose folder is only on a drive that is
// not connected. The question is BAD-2101's (`missingPathDrive`), asked once the folder is gone.
import { lstat } from 'node:fs/promises'
import type { LostWorkMissingDrive } from '../../../shared/fork/lost-work'
import {
  forkMissingDriveWords,
  unpluggedDriveRemovalMessage
} from '../../../shared/fork/missing-drive-words'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import { resolveLinkedWorktreeAdminDir } from '../../git/worktrees/removal/missing-worktree-registration-removal'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { forkNestedRepoWaiver } from '../nested-repo-work/nested-repo-waiver'
import { missingPathDrive } from './lost-work-missing-drive'

/** The drive a gone checkout would be on; null when it is there, unreadable, or really deleted. */
export async function forkUnpluggedDrive(path: string): Promise<LostWorkMissingDrive | null> {
  try {
    await lstat(path)
    return null
  } catch (error) {
    const code = getErrorCode(error)
    return code === 'ENOENT' || code === 'ENOTDIR' ? missingPathDrive(path) : null
  }
}

/** BAD-2149: a delete by name of a checkout Git still records, unless a person saw the drive named. */
export async function forkRefuseUnpluggedDrive(path: string): Promise<void> {
  const drive = forkNestedRepoWaiver().nested ? null : await forkUnpluggedDrive(path)
  if (drive) {
    throw new CheckoutIdentityRefusal(unpluggedDriveRemovalMessage(path, drive))
  }
}

/** Refuses while the companion's repository still records a checkout whose drive is not connected.
 *  Once that record is forgotten there is nothing left to lose, so the workspace can go. */
export async function forkRefuseUnpluggedCompanion(
  member: Pick<TaskFolderMemberCheckout, 'checkoutPath' | 'sourcePath' | 'displayName'>
): Promise<void> {
  const drive = await forkUnpluggedDrive(member.checkoutPath)
  if (!drive) {
    return
  }
  const wslDistro = parseWslUncPath(member.sourcePath)?.distro
  const { adminDir } = await resolveLinkedWorktreeAdminDir(
    member.sourcePath,
    member.checkoutPath,
    wslDistro ? { wslDistro } : {}
  )
  if (adminDir) {
    throw new Error(
      `Refusing to remove companion "${member.displayName}" at ${member.checkoutPath}: ${forkMissingDriveWords(drive)}, so its files may only be out of reach. Connect the drive and delete again. If the drive is gone for good, forget that checkout first in Lost work.`
    )
  }
}
