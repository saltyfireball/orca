// BAD-2358 (FORK.md "Backup of Orca's own state"): what the app, the CLI and the host say of a backup.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { pairingCallerReportParams } from './pairing-caller-report-params'

export const STATE_BACKUP_LEFT_OUT =
  "Not in a backup: workspace files, the agents' own transcripts, open tabs and terminals, sign-ins, paired devices and servers, shared bots, and keys."

export const STATE_BACKUP_SIGN_IN_AGAIN =
  'On another computer, sign in again to your agent accounts and connected apps, enter API keys, environment values and a proxy address again, and pair your phones, computers and servers again.'

export const STATE_BACKUP_KEEP_DEFAULT = 7
const STATE_BACKUP_KEEP_MAX = 365

export const FORK_STATE_BACKUP_STATUS_METHOD = 'fork.stateBackup.status' as const
export const FORK_STATE_BACKUP_SET_METHOD = 'fork.stateBackup.set' as const
export const FORK_STATE_BACKUP_KEY_METHOD = 'fork.stateBackup.key' as const
export const FORK_STATE_BACKUP_RUN_METHOD = 'fork.stateBackup.run' as const

export const ForkStateBackupStatusParams = lazyZodSchema(() => z.object({}))

const Keep = lazyZodSchema(() => z.number().int().min(1).max(STATE_BACKUP_KEEP_MAX))

export const ForkStateBackupSetParams = lazyZodSchema(() =>
  z.discriminatedUnion('on', [
    z.object({
      on: z.literal(true),
      folder: z.string().trim().min(1).max(4096),
      keep: Keep.optional(),
      ...pairingCallerReportParams()
    }),
    z.object({ on: z.literal(false), ...pairingCallerReportParams() })
  ])
)
export type ForkStateBackupSetParams = z.infer<typeof ForkStateBackupSetParams>

export const ForkStateBackupKeyParams = lazyZodSchema(() =>
  z.object({
    /** Makes a new key; without it the present one is shown again. */
    renew: z.boolean().optional(),
    ...pairingCallerReportParams()
  })
)

export const ForkStateBackupRunParams = lazyZodSchema(() =>
  z.object({ ...pairingCallerReportParams() })
)

export type ForkStateBackupStatus = {
  on: boolean
  folder: string | null
  keep: number
  hasKey: boolean
  running: boolean
  last: { at: number; path: string; bytes: number } | null
  /** The last try, when it failed and none has worked since. */
  failure: { at: number; error: string } | null
  /** Why this computer cannot keep the key safe, which keeps the backup off. */
  cannotProtectKey: string | null
  /** Who can still read the key where it is kept, when the computer has no keychain. */
  keyWarning: string | null
}

/** `key` only when this call made one: it is shown then, and after that only when a person asks. */
export type ForkStateBackupSetResult = { status: ForkStateBackupStatus; key?: string }
/** `earlierKey` after a new one was made: it still opens the backups made before, and is kept nowhere. */
export type ForkStateBackupKeyResult = { key: string; earlierKey?: string }
