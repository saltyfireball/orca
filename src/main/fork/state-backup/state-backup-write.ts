// BAD-2358 (FORK.md "Backup of Orca's own state"): makes one encrypted file. Runs on the backup's worker
// thread. The plain copies stay in the data folder, readable by this user only, and go when it ends; the
// target folder only ever holds encrypted bytes.
import { createGzip } from 'node:zlib'
import { Readable } from 'node:stream'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { create } from 'tar'
import { isFileMissing } from '#shared/errors/errno-code'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  agentSessionAttachmentStoreRoot,
  isAgentSessionAttachmentPartFile,
  isAgentSessionAttachmentUploadId
} from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { journalDatabasePath } from '../../native-chat/agent-session-journal/database/journal-database-files'
import { openProfileStateDatabaseReadOnly } from '../../persistence/profile-state/database/profile-state-database'
import { readProfileStateParsedSnapshot } from '../../persistence/profile-state/documents/profile-state-documents'
import { syncDirectory } from '../../filesystem/durable-file-write'
import { keepOnly, snapshotDatabase } from './state-backup-database'
import { openBackupFile, writeBackupFile } from './state-backup-file'
import { BackupFolderMissingError, removeOwnFiles } from './state-backup-folder'
import {
  BACKUP_BOT_FILES,
  BACKUP_ENTRIES,
  BACKUP_FILE_SUFFIX,
  backupStagingFolder,
  isBotFolderName,
  isBotMemoryFile,
  liveChatDatabase,
  liveItemDatabase,
  type StateBackupManifest
} from './state-backup-layout'
import { backedUpState } from './state-backup-profile'
import {
  KEPT_CHAT_META,
  KEPT_CHAT_TABLES,
  KEPT_ITEM_TABLES,
  LEASE_RELEASED_SQL
} from './state-backup-tables'

export type StateBackupJob = {
  userDataPath: string
  profileId: string
  profileDatabase: string
  botsRoot: string
  appVersion: string
  /** Where the encrypted file goes. Never made here: a missing one is a disk that is not connected. */
  folder: string
  keep: number
  key: Buffer
  installId: string
  now: number
}

export type StateBackupResult = { path: string; bytes: number; removed: number }

const PARTIAL_SUFFIX = '.partial'
const SPARE_BYTES = 512 * 1024 * 1024

export async function writeStateBackup(
  job: StateBackupJob,
  signal?: AbortSignal
): Promise<StateBackupResult> {
  const folder = await stat(job.folder).catch(() => null)
  if (!folder?.isDirectory()) {
    throw new BackupFolderMissingError(job.folder)
  }
  await removeOwnFiles(job, PARTIAL_SUFFIX, 0)
  const staging = backupStagingFolder(job.userDataPath)
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const name = `orca-backup-${new Date(job.now).toISOString().slice(0, 19).replaceAll(':', '')}`
  const target = join(job.folder, `${name}${BACKUP_FILE_SUFFIX}`)
  const partial = `${target}${PARTIAL_SUFFIX}`
  try {
    await requireSpace(job)
    await stage(job, staging, signal)
    const wrote = await writeBackupFile(
      partial,
      archiveOf(staging, await readdir(staging)),
      job.key,
      { installId: job.installId, createdAt: job.now },
      signal
    )
    // Read back from the disk it is on: a file that does not open is not a backup.
    if ((await openBackupFile(partial, job.key, null, signal)) !== wrote) {
      throw new Error('The backup did not read back as it was written')
    }
    await rename(partial, target)
    await syncDirectory(job.folder).catch(() => {})
  } finally {
    await Promise.all([
      rm(staging, { recursive: true, force: true }),
      rm(partial, { force: true }).catch(() => {})
    ])
  }
  return {
    path: target,
    bytes: (await stat(target)).size,
    removed: await removeOwnFiles(job, BACKUP_FILE_SUFFIX, job.keep - 1, target)
  }
}

function archiveOf(staging: string, names: string[]): NodeJS.ReadableStream {
  const tar = Readable.from(create({ cwd: staging, strict: true }, names))
  const zip = createGzip({ level: 3 })
  tar.on('error', (error) => zip.destroy(error))
  return tar.pipe(zip)
}

/** Two copies of the databases stand in the data folder for a moment; a backup must not fill that disk. */
async function requireSpace(job: StateBackupJob): Promise<void> {
  const files = [
    liveChatDatabase(job.userDataPath),
    liveItemDatabase(job.userDataPath),
    job.profileDatabase
  ]
  const sizes = await Promise.all(
    files
      .flatMap((path) => [path, `${path}-wal`])
      .map((path) =>
        stat(path).then(
          ({ size }) => size,
          () => 0
        )
      )
  )
  const needed = 2 * sizes.reduce((sum, size) => sum + size, 0) + SPARE_BYTES
  const disk = await statfs(job.userDataPath)
  if (disk.bavail * disk.bsize < needed) {
    throw new Error(
      `The disk with Orca's data has too little free space to make a backup: it needs ${Math.ceil(needed / 1024 ** 3)} GB for a moment.`
    )
  }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    (error: unknown) => {
      if (isFileMissing(error)) {
        return false
      }
      throw error
    }
  )
}

async function stage(job: StateBackupJob, staging: string, signal?: AbortSignal): Promise<void> {
  const state = await stageProfile(job, staging)
  signal?.throwIfAborted()
  const chats = liveChatDatabase(job.userDataPath)
  const metaKept = KEPT_CHAT_META.map((key) => `key GLOB '${key}'`).join(' OR ')
  if (await exists(chats)) {
    await snapshotDatabase(chats, join(staging, 'snapshot.db'))
    signal?.throwIfAborted()
    keepOnly(join(staging, 'snapshot.db'), join(staging, BACKUP_ENTRIES.chats), KEPT_CHAT_TABLES, [
      `DELETE FROM agent_session_store_meta WHERE NOT (${metaKept})`,
      LEASE_RELEASED_SQL
    ])
  }
  const items = liveItemDatabase(job.userDataPath)
  if (await exists(items)) {
    await snapshotDatabase(items, join(staging, 'snapshot.db'))
    keepOnly(join(staging, 'snapshot.db'), join(staging, BACKUP_ENTRIES.items), KEPT_ITEM_TABLES)
  }
  signal?.throwIfAborted()
  const bots = [state.bots, state.botsNewerAgents, state.botsOverLimits].flatMap((list) =>
    Array.isArray(list) ? list.filter(isPlainRecord) : []
  )
  for (const { folder } of bots) {
    if (isBotFolderName(folder)) {
      await stageBotHome(join(job.botsRoot, folder), join(staging, BACKUP_ENTRIES.bots, folder))
    }
  }
  await stageAttachments(
    agentSessionAttachmentStoreRoot(job.userDataPath),
    join(staging, BACKUP_ENTRIES.attachments)
  )
  const manifest: StateBackupManifest = {
    createdAt: job.now,
    appVersion: job.appVersion,
    dataFolder: job.userDataPath,
    bots: bots.length,
    automations: Array.isArray(state.automations) ? state.automations.length : 0,
    projects: Array.isArray(state.repos) ? state.repos.length : 0,
    chatsNotConverted: await exists(journalDatabasePath(job.userDataPath))
  }
  await writeFile(join(staging, BACKUP_ENTRIES.manifest), JSON.stringify(manifest), { mode: 0o600 })
}

async function stageProfile(
  job: StateBackupJob,
  staging: string
): Promise<Record<string, unknown>> {
  const snapshot = join(staging, 'snapshot.db')
  await snapshotDatabase(job.profileDatabase, snapshot)
  const opened = openProfileStateDatabaseReadOnly(snapshot, job.profileId)
  let state: Record<string, unknown>
  try {
    state = backedUpState(readProfileStateParsedSnapshot(opened.db).state)
  } finally {
    opened.db.close()
  }
  for (const suffix of ['', '-wal', '-shm']) {
    await rm(`${snapshot}${suffix}`, { force: true })
  }
  await writeFile(join(staging, BACKUP_ENTRIES.state), JSON.stringify(state), { mode: 0o600 })
  return state
}

/** A plain file only: a link in a bot's home or the attachments could lead anywhere. */
async function stageFile(source: string, target: string, shared: boolean): Promise<void> {
  const info = await lstat(source).catch((error: unknown) => {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  })
  if (!info?.isFile()) {
    return
  }
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  // An attachment never changes once it is there, so a second name for it costs no space.
  if (
    shared &&
    (await link(source, target).then(
      () => true,
      () => false
    ))
  ) {
    return
  }
  await copyFile(source, target)
}

const namesIn = (folder: string): Promise<string[]> =>
  readdir(folder).catch((error: unknown) => {
    if (isFileMissing(error)) {
      return []
    }
    throw error
  })

async function stageBotHome(home: string, target: string): Promise<void> {
  for (const name of BACKUP_BOT_FILES) {
    await stageFile(join(home, name), join(target, name), false)
  }
  for (const name of await namesIn(join(home, 'memory'))) {
    if (isBotMemoryFile(name)) {
      await stageFile(join(home, 'memory', name), join(target, 'memory', name), false)
    }
  }
}

async function stageAttachments(root: string, target: string): Promise<void> {
  for (const upload of await namesIn(root)) {
    if (!isAgentSessionAttachmentUploadId(upload)) {
      continue
    }
    for (const name of await namesIn(join(root, upload))) {
      // Electron's fs reads a .asar as a folder, and a backup with one would not restore.
      if (!isAgentSessionAttachmentPartFile(name) && !/\.asar$/i.test(name)) {
        await stageFile(join(root, upload, name), join(target, upload, name), true)
      }
    }
  }
}
