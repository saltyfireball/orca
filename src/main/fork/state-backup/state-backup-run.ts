// BAD-2358: one backup of the profile this data folder runs on.
import { getActiveProfileStateLocation } from '../../persistence/profile-state/offline-access/profile-state-active-location'
import type { StateBackupWorkerRequest } from './state-backup-request'
import { writeStateBackup, type StateBackupResult } from './state-backup-write'

export async function runStateBackup({
  key,
  ...request
}: StateBackupWorkerRequest): Promise<StateBackupResult> {
  const profile = getActiveProfileStateLocation(request.userDataPath)
  if (!profile) {
    throw new Error('There is no profile to back up in this data folder')
  }
  return writeStateBackup({
    ...request,
    key: Buffer.from(key),
    profileId: profile.profileId,
    profileDatabase: profile.databaseFile
  })
}
