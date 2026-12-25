// BAD-2127: the drive named where workspace cleanup says it could not read a checkout.
import { translate } from '@/i18n/i18n'
import type { LostWorkMissingDrive } from '../../../../shared/fork/lost-work'

export function forkCleanupDriveLabel(drive: LostWorkMissingDrive): string {
  return drive.state === 'not-mounted'
    ? translate('fork.cleanupDrive.notMounted', 'Drive not connected: {{path}}', {
        path: drive.path
      })
    : translate(
        'fork.cleanupDrive.unknown',
        'Could not tell whether a drive is mounted at {{path}}',
        { path: drive.path }
      )
}

export function forkCleanupDriveFailure(drive: LostWorkMissingDrive): string {
  return translate(
    'fork.cleanupDrive.failure',
    '{{label}}. This workspace may only be out of reach. Connect the drive and try again; deleting it now loses its staged changes.',
    { label: forkCleanupDriveLabel(drive) }
  )
}
