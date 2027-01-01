// BAD-2358 (FORK.md "Backup of Orca's own state"): behind `orca backup` and the Settings card. Everything
// but the status is a person's: an agent could send the chats elsewhere, read the key, or push out old backups.
import { defineMethod } from '../../core'
import {
  FORK_STATE_BACKUP_KEY_METHOD,
  FORK_STATE_BACKUP_RUN_METHOD,
  FORK_STATE_BACKUP_SET_METHOD,
  FORK_STATE_BACKUP_STATUS_METHOD,
  ForkStateBackupKeyParams,
  ForkStateBackupRunParams,
  ForkStateBackupSetParams,
  ForkStateBackupStatusParams
} from '#shared/fork/state-backup'
import { forkRequireOwnerPerson } from '../../../../fork/pairing-person/pairing-person-rpc'
import { forkStateBackup } from '../../../../fork/state-backup/state-backup-live'

export const FORK_STATE_BACKUP_METHODS = [
  defineMethod({
    name: FORK_STATE_BACKUP_STATUS_METHOD,
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkStateBackupStatusParams,
    handler: async () => forkStateBackup().status()
  }),
  defineMethod({
    name: FORK_STATE_BACKUP_SET_METHOD,
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkStateBackupSetParams,
    handler: async (params, context) => {
      const what = params.on ? `Back up to ${params.folder}.` : 'Switch the backup off.'
      await forkRequireOwnerPerson(context, 'state-backup', params, what)
      return forkStateBackup().set(params)
    }
  }),
  defineMethod({
    name: FORK_STATE_BACKUP_KEY_METHOD,
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkStateBackupKeyParams,
    handler: async (params, context) => {
      const renew = params.renew === true
      const what = renew ? 'Make a new backup key and show it.' : 'Show the backup key.'
      await forkRequireOwnerPerson(context, 'state-backup', params, what)
      return forkStateBackup().key(renew)
    }
  }),
  defineMethod({
    name: FORK_STATE_BACKUP_RUN_METHOD,
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkStateBackupRunParams,
    handler: async (params, context) => {
      await forkRequireOwnerPerson(context, 'state-backup', params, 'Make a backup now.')
      return forkStateBackup().runNow()
    }
  })
] as const
