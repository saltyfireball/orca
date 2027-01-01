// BAD-2358 (FORK.md "Backup of Orca's own state"): `orca backup restore <file>`, with Orca stopped.
import { resolve } from 'node:path'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import type { HandlerContext } from '../dispatch/dispatch'
import { reenterPackagedElectron } from '../runtime/app-launch/packaged-cli-interpreter'
import { RuntimeClientError } from '../runtime/connection/types'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { acquireProfileStateMaintenance } from '../../main/persistence/profile-state/access/profile-state-access'
import {
  forkCallerProcessAgent,
  openStateBackup,
  parseBackupKey,
  type OpenedStateBackup
} from '../../main/fork/state-backup/state-backup-cli'
import { STATE_BACKUP_LEFT_OUT, STATE_BACKUP_SIGN_IN_AGAIN } from '#shared/fork/state-backup'
import { forkRefuseOfflineAgent } from './agent-hooks-person'
import { terminalBackupPrompts, type BackupPrompts } from './backup-prompts'

function refuse(message: string): never {
  throw new RuntimeClientError('runtime_error', message)
}

async function requireStopped(client: HandlerContext['client']): Promise<void> {
  const status = await client.getOfflineRuntimeAdmission()
  if (status.reachable || status.legacyPidRunning) {
    refuse('Orca is running. Quit it first, and stop `orca serve` if it runs here; then restore.')
  }
}

/** Waits for the key and the yes before anything here moves. */
export async function restoreBackup(
  request: { file: string; userDataPath: string; profileId?: string },
  client: HandlerContext['client'],
  prompts: BackupPrompts,
  print: (text: string) => void
): Promise<void> {
  await requireStopped(client)
  const key = parseBackupKey(await prompts.askKey('The key of this backup (it does not show): '))
  if (!key) {
    refuse(
      'That is not a backup key: it is 64 letters and digits, in groups of 4. Nothing was changed.'
    )
  }
  print('Opening the backup...')
  const backup = await openStateBackup(request.file, key, request)
  try {
    print(describe(backup, request.userDataPath))
    if (!(await prompts.confirm('Type restore to go on: ', 'restore'))) {
      refuse('Not restored. Nothing was changed.')
    }
    const maintenance = acquireProfileStateMaintenance(request.userDataPath)
    try {
      await requireStopped(client)
      const { kept } = await backup.apply(maintenance)
      print(
        [
          'Restored. Start Orca to use it.',
          `What was here before is in ${kept}. Delete that folder when you no longer need it.`,
          STATE_BACKUP_SIGN_IN_AGAIN
        ].join('\n')
      )
    } finally {
      maintenance.release()
    }
  } finally {
    await backup.close()
  }
}

function describe({ manifest, replaces }: OpenedStateBackup, dataFolder: string): string {
  const moved = manifest.dataFolder !== dataFolder
  return [
    '',
    `Backup of ${new Date(manifest.createdAt).toLocaleString()}, made by Orca ${manifest.appVersion}. Projects: ${manifest.projects}. Bots: ${manifest.bots}. Automations: ${manifest.automations}. And the chats.`,
    '',
    `It replaces the chats, bots, automations, projects and settings in ${dataFolder}:`,
    ...replaces.map((path) => `  ${path}`),
    'and the soul, memory and picture of each bot in the backup. What is replaced is kept in a folder of its own in that data folder.',
    '',
    STATE_BACKUP_LEFT_OUT,
    'Automations that were on run again here. Turn Orca off on the other computer if both would run them.',
    ...(moved
      ? [
          `The backup is from ${manifest.dataFolder}. Pictures and files sent in chats come back, but chats look for them in that folder, so here they may not show.`
        ]
      : []),
    ...(manifest.chatsNotConverted
      ? [
          'Orca was still converting older chats when this was made; some may come back without their text.'
        ]
      : []),
    ''
  ].join('\n')
}

export async function backupRestoreHandler({ client, flags }: HandlerContext): Promise<void> {
  rejectRemoteSelectionFlags(flags, 'a restore; it puts a backup in place on this computer.')
  forkRefuseOfflineAgent(process.env, 'restoring a backup')
  // An agent can clear its own variables, and a terminal is easily made; who started this is not.
  const agent = await forkCallerProcessAgent(process.ppid)
  if (agent) {
    refuse(
      `Refused: restoring a backup needs a person, and ${agent} asked. Ask the user to run the command in their own terminal.`
    )
  }
  const prompts = terminalBackupPrompts()
  if (!prompts) {
    refuse('A restore asks for the key and a yes, so run it in a terminal.')
  }
  reenterPackagedElectron()
  const profileId = getOptionalStringFlag(flags, 'profile-id')
  await restoreBackup(
    {
      file: resolve(getRequiredStringFlag(flags, 'file')),
      userDataPath: getDefaultUserDataPath(),
      ...(profileId ? { profileId } : {})
    },
    client,
    prompts,
    (text) => process.stdout.write(`${text}\n`)
  )
}
