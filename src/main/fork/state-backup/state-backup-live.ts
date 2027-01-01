// BAD-2358: the backup service of this process, started with the fork's other services.
import { sendForkOwnerNotice } from '../idle-recovery/owner-notice'
import type { NoticeRuntime } from '../pairing-person/pairing-person-gate'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { botsRootFolder } from '../../bots/workspaces/bot-home'
import { StateBackupService } from './state-backup-service'
import { runStateBackupWorker } from './state-backup-worker'

let service: StateBackupService | null = null

export function startForkStateBackup(runtime: NoticeRuntime): void {
  if (service || process.env.VITEST) {
    return
  }
  service = new StateBackupService({
    userDataPath: getCanonicalUserDataPath(),
    botsRoot: botsRootFolder(),
    appVersion: process.env.ORCA_APP_VERSION?.trim() || 'unknown',
    run: runStateBackupWorker,
    tellFailed: (error) =>
      sendForkOwnerNotice(runtime, {
        logTag: 'state-backup',
        id: 'fork-state-backup:failed',
        title: "The backup of Orca's state failed",
        body: `${error} Orca tries again every hour. See Settings > Blackfish > Backup.`,
        payload: { event: 'state-backup-failed', error }
      })
  })
  service.start()
}

export function forkStateBackup(): StateBackupService {
  if (!service) {
    throw new Error('The backup has not started on this host yet. Try again in a moment.')
  }
  return service
}
