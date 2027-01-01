// BAD-2358 (FORK.md "Backup of Orca's own state"): `orca backup`.
import { resolve } from 'node:path'
import {
  FORK_STATE_BACKUP_KEY_METHOD,
  FORK_STATE_BACKUP_RUN_METHOD,
  FORK_STATE_BACKUP_SET_METHOD,
  FORK_STATE_BACKUP_STATUS_METHOD,
  STATE_BACKUP_LEFT_OUT,
  type ForkStateBackupKeyResult,
  type ForkStateBackupSetResult,
  type ForkStateBackupStatus
} from '#shared/fork/state-backup'
import { isMethodUnknown } from '#shared/older-versions/hosts-before'
import { getOptionalPositiveIntegerFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { forkCliCallerReport } from './caller-reason'

const KEEP_THE_KEY =
  'Keep it somewhere else than the backups, such as a password manager. Without it nobody can open them.'

function incompatible(error: unknown): never {
  if (isMethodUnknown(error)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host makes no backups. It needs a Blackfish build with BAD-2358.'
    )
  }
  throw error
}

const when = (ms: number): string => new Date(ms).toLocaleString()

function formatBackupStatus(status: ForkStateBackupStatus): string {
  const { last, failure } = status
  return [
    status.on
      ? `The backup is on: once a day to ${status.folder}, the newest ${status.keep} kept.`
      : 'The backup is off. Switch it on with `orca backup on <folder>`.',
    ...(status.running ? ['One is being made now.'] : []),
    ...(last
      ? [`Last backup: ${when(last.at)}, ${(last.bytes / 1e6).toFixed(1)} MB, ${last.path}`]
      : status.on && !status.running
        ? ['There is none yet.']
        : []),
    ...(failure
      ? [`Failed ${when(failure.at)}: ${failure.error} It is tried again every hour.`]
      : []),
    ...(status.cannotProtectKey
      ? [`It cannot be switched on here: ${status.cannotProtectKey}`]
      : status.keyWarning
        ? [`Where the key is kept: ${status.keyWarning}`]
        : []),
    STATE_BACKUP_LEFT_OUT
  ].join('\n')
}

export const FORK_BACKUP_HANDLERS: Record<string, CommandHandler> = {
  'backup status': async (ctx) => {
    const result = await ctx.client
      .call<ForkStateBackupStatus>(FORK_STATE_BACKUP_STATUS_METHOD, {})
      .catch(incompatible)
    printResult(result, ctx.json, formatBackupStatus)
  },
  'backup on': async (ctx) => {
    const folder = getRequiredStringFlag(ctx.flags, 'folder')
    const keep = getOptionalPositiveIntegerFlag(ctx.flags, 'keep')
    const result = await ctx.client
      .call<ForkStateBackupSetResult>(FORK_STATE_BACKUP_SET_METHOD, {
        on: true,
        // A path on a paired server is that server's to read.
        folder: ctx.client.isRemote ? folder : resolve(ctx.cwd, folder),
        ...(keep === undefined ? {} : { keep }),
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    printResult(result, ctx.json, ({ status, key }) =>
      [
        formatBackupStatus(status),
        ...(key ? ['', `The key, shown this once: ${key}`, KEEP_THE_KEY] : [])
      ].join('\n')
    )
  },
  'backup off': async (ctx) => {
    const result = await ctx.client
      .call<ForkStateBackupSetResult>(FORK_STATE_BACKUP_SET_METHOD, {
        on: false,
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    printResult(
      result,
      ctx.json,
      () => 'The backup is off. The files already made stay where they are, and so does the key.'
    )
  },
  'backup now': async (ctx) => {
    const result = await ctx.client
      .call<ForkStateBackupStatus>(FORK_STATE_BACKUP_RUN_METHOD, forkCliCallerReport(ctx.flags))
      .catch(incompatible)
    printResult(result, ctx.json, () => 'Started. `orca backup status` says how it went.')
  },
  'backup key': async (ctx) => {
    const renew = ctx.flags.has('new')
    const result = await ctx.client
      .call<ForkStateBackupKeyResult>(FORK_STATE_BACKUP_KEY_METHOD, {
        renew,
        ...forkCliCallerReport(ctx.flags)
      })
      .catch(incompatible)
    printResult(result, ctx.json, ({ key, earlierKey }) =>
      [
        key,
        KEEP_THE_KEY,
        ...(earlierKey
          ? [
              `Backups made before now open only with the earlier key, shown this once: ${earlierKey}`
            ]
          : [])
      ].join('\n')
    )
  },
  // Loaded only for a restore: it brings the databases with it.
  'backup restore': async (context) =>
    (await import('./backup-restore.js')).backupRestoreHandler(context)
}
