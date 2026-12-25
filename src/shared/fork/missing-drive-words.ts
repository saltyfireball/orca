// BAD-2127: why cleanup kept a checkout whose drive is not connected, for logs, errors and the CLI.
import type { LostWorkMissingDrive } from './lost-work'

export function forkMissingDriveWords(drive: LostWorkMissingDrive): string {
  return drive.state === 'not-mounted'
    ? `nothing is mounted at ${drive.path}`
    : `Orca could not tell whether a drive is mounted at ${drive.path}`
}
