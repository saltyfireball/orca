// BAD-2127, BAD-2149: why a checkout whose drive is not connected is kept, for logs, errors and the CLI.
import type { LostWorkMissingDrive } from './lost-work'

export function forkMissingDriveWords(drive: LostWorkMissingDrive): string {
  return drive.state === 'not-mounted'
    ? `nothing is mounted at ${drive.path}`
    : `Orca could not tell whether a drive is mounted at ${drive.path}`
}

export const UNPLUGGED_DRIVE_REMOVAL_PREFIX =
  "This workspace's folder may be on a drive that is not connected"

export function unpluggedDriveRemovalMessage(path: string, drive: LostWorkMissingDrive): string {
  return `${UNPLUGGED_DRIVE_REMOVAL_PREFIX}: ${forkMissingDriveWords(drive)}. Deleting ${path} now would drop its Git record, with any staged changes and its link to the branch, so nothing was deleted. Connect the drive, then delete again. A person can delete it anyway with Force Delete in the Orca window; --force does not.`
}
