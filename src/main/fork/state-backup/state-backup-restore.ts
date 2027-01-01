// BAD-2358 (FORK.md "Backup of Orca's own state"): puts a backup in place of the state here, with Orca
// stopped. Two steps, so a person can be asked between them: `openStateBackup` decrypts and checks the
// whole file in a folder of its own, and `apply` moves the state here aside and the backup in.
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar'
import { SCHEMA_VERSION } from '#shared/orca-profiles/constants'
import { isPlainRecord } from '#shared/validation/plain-record'
import { connectorStateFolder } from '../../bots/core/profile-state-root'
import {
  agentSessionAttachmentStoreRoot,
  isAgentSessionAttachmentUploadId
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  JOURNAL_DOMAIN_SCHEMA_VERSION,
  journalDatabasePath
} from '../../native-chat/agent-session-journal/database/journal-database-files'
import type { ProfileStateMaintenance } from '../../persistence/profile-state/access/profile-state-access'
import {
  createProfileStateDatabaseBackupId,
  profileStateDatabaseBackupPath
} from '../../persistence/profile-state/backup/profile-state-backup-path'
import {
  openProfileStateDatabaseReadOnly,
  openWritableProfileStateDatabase
} from '../../persistence/profile-state/database/profile-state-database'
import {
  importProfileStateJson,
  readProfileStateParsedSnapshot
} from '../../persistence/profile-state/documents/profile-state-documents'
import {
  getProfileStateExports,
  rollbackProfileState
} from '../../persistence/profile-state/recovery/profile-state-recovery-command'
import { profileHasPendingProjectMove } from '../../orca-profiles/project-transfer/profile-project-move-record'
import { BOT_ITEMS_SCHEMA_VERSION } from '../../bots/items/bot-items-store-path'
import { restoredState } from './state-backup-profile'
import { checkDatabase } from './state-backup-database'
import { DamagedBackupError, NewerBackupError, openBackupFile } from './state-backup-file'
import {
  BACKUP_BOT_FILES,
  BACKUP_ENTRIES,
  isBotFolderName,
  isBotMemoryFile,
  liveChatDatabase,
  liveItemDatabase,
  ManifestSchema,
  type StateBackupManifest
} from './state-backup-layout'

const SIDECARS = ['', '-wal', '-shm', '-journal']
/** What a restart would pick up again of the chats that were open here. */
const RESTART_FILES = ['agent-session-recovery.json', 'agent-session-recovery-automatic.json']

type Target = { userDataPath: string; profileId?: string }

export type OpenedStateBackup = {
  manifest: StateBackupManifest
  /** The state here that `apply` moves aside, as paths. */
  replaces: string[]
  apply(maintenance: ProfileStateMaintenance): Promise<{ kept: string }>
  /** Removes the decrypted copy. */
  close(): Promise<void>
}

/** Every name a backup can hold; anything else is refused, so an entry never lands elsewhere. */
function isKnownEntry(path: string): boolean {
  const [top, folder, ...rest] = path.replace(/\/$/, '').split('/')
  const files: readonly string[] = BACKUP_BOT_FILES
  switch (top) {
    case BACKUP_ENTRIES.manifest:
    case BACKUP_ENTRIES.state:
    case BACKUP_ENTRIES.chats:
    case BACKUP_ENTRIES.items:
      return folder === undefined
    case BACKUP_ENTRIES.bots:
      return (
        folder === undefined ||
        (isBotFolderName(folder) &&
          (rest.length === 0 ||
            (rest.length === 1 && (files.includes(rest[0]) || rest[0] === 'memory')) ||
            (rest.length === 2 && rest[0] === 'memory' && isBotMemoryFile(rest[1]))))
      )
    case BACKUP_ENTRIES.attachments:
      return (
        folder === undefined ||
        (isAgentSessionAttachmentUploadId(folder) &&
          rest.length < 2 &&
          !['.', '..'].includes(rest[0]) &&
          !/[\\\0]/.test(rest[0] ?? ''))
      )
    default:
      return false
  }
}

const present = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false
  )

export async function openStateBackup(
  file: string,
  key: Buffer,
  target: Target
): Promise<OpenedStateBackup> {
  const folder = join(target.userDataPath, `fork-state-restore-${Date.now()}`)
  const content = join(folder, 'content')
  await mkdir(content, { recursive: true, mode: 0o700 })
  const close = (): Promise<void> => rm(folder, { recursive: true, force: true })
  try {
    const archive = join(folder, 'archive.tgz')
    await openBackupFile(file, key, archive)
    await extract({
      input: createReadStream(archive).pipe(createGunzip()),
      cwd: content,
      strict: true,
      preserveOwner: false,
      onEntry: (entry) => {
        if (!['File', 'OldFile', 'Directory'].includes(entry.type) || !isKnownEntry(entry.path)) {
          throw new DamagedBackupError()
        }
      }
    })
    await rm(archive)
    const manifest = await readManifest(content)
    const databases = { chats: join(content, 'chats.db'), items: join(content, 'bot-items.db') }
    if (await present(databases.chats)) {
      checkDatabase(databases.chats, JOURNAL_DOMAIN_SCHEMA_VERSION)
    }
    if (await present(databases.items)) {
      checkDatabase(databases.items, BOT_ITEMS_SCHEMA_VERSION)
    }
    const plan = await planOf(content, target)
    return {
      manifest,
      replaces: (
        await Promise.all(plan.aside.map(async (path) => ((await present(path)) ? [path] : [])))
      ).flat(),
      apply: (maintenance) => apply(content, target, plan, maintenance),
      close
    }
  } catch (error) {
    await close()
    throw error
  }
}

async function readManifest(content: string): Promise<StateBackupManifest> {
  const parse = async (name: string): Promise<unknown> =>
    JSON.parse(await readFile(join(content, name), 'utf8'))
  const state = await parse(BACKUP_ENTRIES.state)
  if (!isPlainRecord(state)) {
    throw new DamagedBackupError()
  }
  if (typeof state.schemaVersion === 'number' && state.schemaVersion > SCHEMA_VERSION) {
    throw new NewerBackupError()
  }
  return ManifestSchema.parse(await parse(BACKUP_ENTRIES.manifest))
}

type Plan = {
  profile: ReturnType<typeof getProfileStateExports>
  botsRoot: string
  /** Moved to the kept folder whole. */
  aside: string[]
  /** From the backup to its place. */
  put: { from: string; to: string }[]
  /** A bot's files: the ones here are copied to the kept folder, the rest of its home stays. */
  botFiles: string[]
}

async function planOf(content: string, target: Target): Promise<Plan> {
  const data = target.userDataPath
  const profile = getProfileStateExports(data, target.profileId)
  const databases = [
    { from: join(content, BACKUP_ENTRIES.chats), to: liveChatDatabase(data) },
    { from: join(content, BACKUP_ENTRIES.items), to: liveItemDatabase(data) },
    { from: join(content, BACKUP_ENTRIES.attachments), to: agentSessionAttachmentStoreRoot(data) }
  ]
  const bots = join(content, BACKUP_ENTRIES.bots)
  const botFiles = (await present(bots)) ? await filesBelow(bots) : []
  return {
    profile,
    botsRoot: connectorStateFolder('bots', data),
    aside: [
      ...[liveChatDatabase(data), journalDatabasePath(data), liveItemDatabase(data)].flatMap(
        (path) => SIDECARS.map((suffix) => `${path}${suffix}`)
      ),
      agentSessionAttachmentStoreRoot(data),
      ...RESTART_FILES.map((name) => join(data, name)),
      profile.databaseFile
    ],
    put: (
      await Promise.all(databases.map(async (move) => ((await present(move.from)) ? [move] : [])))
    ).flat(),
    botFiles
  }
}

async function filesBelow(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true })
  const files = await Promise.all(
    entries.map(async (name) => ((await stat(join(root, name))).isFile() ? [name] : []))
  )
  return files.flat()
}

async function apply(
  content: string,
  target: Target,
  plan: Plan,
  maintenance: ProfileStateMaintenance
): Promise<{ kept: string }> {
  const { profile } = plan
  maintenance.assertProfile(profile.profileId, profile.dataFile, profile.databaseFile)
  // Asked again by the last step; asked here too so it is refused before anything moved.
  if (profileHasPendingProjectMove(profile.profileId, target.userDataPath)) {
    throw new Error('A project move between two profiles is not finished. Finish it in Orca first.')
  }
  const kept = join(
    target.userDataPath,
    `replaced-by-restore-${new Date().toISOString().slice(0, 19).replaceAll(':', '')}`
  )
  await mkdir(kept, { mode: 0o700 })
  const undo: (() => Promise<unknown>)[] = []
  const move = async (from: string, to: string): Promise<void> => {
    await rename(from, to)
    undo.push(() => rename(to, from))
  }
  try {
    for (const path of plan.aside) {
      // The last step copies the profile's own files aside itself.
      if (path !== profile.databaseFile && (await present(path))) {
        await move(path, join(kept, path.slice(dirname(path).length + 1)))
      }
    }
    for (const { from, to } of plan.put) {
      await move(from, to)
    }
    for (const name of plan.botFiles) {
      await putBotFile(
        join(content, BACKUP_ENTRIES.bots, name),
        join(plan.botsRoot, name),
        join(kept, 'bots', name),
        undo
      )
    }
    const replaced = await putProfile(content, target, profile, maintenance)
    await rename(replaced, join(kept, 'profile'))
  } catch (error) {
    for (const step of undo.toReversed()) {
      await step()
    }
    await rm(join(kept, 'bots'), { recursive: true, force: true })
    throw error
  }
  return { kept }
}

async function putBotFile(
  from: string,
  to: string,
  kept: string,
  undo: (() => Promise<unknown>)[]
): Promise<void> {
  await mkdir(dirname(to), { recursive: true })
  if (await present(to)) {
    await mkdir(dirname(kept), { recursive: true })
    await rename(to, kept)
    undo.push(() => rename(kept, to))
  }
  await copyFile(from, to)
  undo.push(() => rm(to, { force: true }))
}

/** Null when it cannot be read, which may be why a person restores. */
function readProfileHere(profile: Plan['profile']): Record<string, unknown> | null {
  try {
    const opened = openProfileStateDatabaseReadOnly(profile.databaseFile, profile.profileId)
    try {
      return readProfileStateParsedSnapshot(opened.db).state
    } finally {
      opened.db.close()
    }
  } catch {
    return null
  }
}

/** The saved profile goes in the way `orca profile state rollback --backup` puts one back, which copies
 *  every file it replaces aside first. Answers the folder it copied them to. */
async function putProfile(
  content: string,
  target: Target,
  profile: Plan['profile'],
  maintenance: ProfileStateMaintenance
): Promise<string> {
  const made = join(dirname(content), 'profile-state.db')
  const backup: unknown = JSON.parse(await readFile(join(content, BACKUP_ENTRIES.state), 'utf8'))
  const state = restoredState(isPlainRecord(backup) ? backup : {}, readProfileHere(profile))
  const opened = openWritableProfileStateDatabase(made, profile.profileId)
  try {
    importProfileStateJson(opened.db, JSON.stringify(state))
    // The rollback takes one file that needs no other beside it.
    opened.db.pragma('wal_checkpoint(TRUNCATE)')
    opened.db.pragma('journal_mode = DELETE')
  } finally {
    opened.db.close()
  }
  const backupId = createProfileStateDatabaseBackupId()
  const staged = profileStateDatabaseBackupPath(profile.databaseFile, backupId)
  await rename(made, staged)
  try {
    return rollbackProfileState(
      target.userDataPath,
      { kind: 'sqlite', backupId },
      maintenance,
      profile.profileId
    ).quarantineDirectory
  } finally {
    await rm(staged, { force: true })
  }
}
