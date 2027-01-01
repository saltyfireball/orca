// BAD-2358: the names inside a backup, and where each part lives in the data folder.
import { join } from 'node:path'
import { z } from 'zod'
import { BOT_AVATAR_FILE } from '#shared/bot-avatar'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-database-files'
import { botItemsStoreFile } from '../../bots/items/bot-items-store-path'

export const BACKUP_FILE_SUFFIX = '.orcabackup'

export const BACKUP_ENTRIES = {
  manifest: 'manifest.json',
  state: 'state.json',
  chats: 'chats.db',
  items: 'bot-items.db',
  bots: 'bots',
  attachments: 'attachments'
} as const

/** A bot's own words and face; the rest of its home is workspace files or is written again by Orca. */
export const BACKUP_BOT_FILES = ['SOUL.md', 'MEMORY.md', BOT_AVATAR_FILE] as const

export const isBotFolderName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)

export const isBotMemoryFile = (name: string): boolean => /^[^/\\:]+\.md$/i.test(name)

export const backupStagingFolder = (userDataPath: string): string =>
  join(userDataPath, 'fork-state-backup-work')

export const liveChatDatabase = journalDomainDatabasePath

export const liveItemDatabase = botItemsStoreFile

export const ManifestSchema = lazyZodSchema(() =>
  z.object({
    createdAt: z.number(),
    appVersion: z.string(),
    /** Chats name their pictures and files by this path. */
    dataFolder: z.string(),
    bots: z.number(),
    automations: z.number(),
    projects: z.number(),
    /** An older Orca's chat file was still there, so some chats may hold a name and no history. */
    chatsNotConverted: z.boolean()
  })
)
export type StateBackupManifest = z.infer<typeof ManifestSchema>
