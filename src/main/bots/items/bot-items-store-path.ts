// BAD-2358: apart from its owners so the CLI can name this file without loading the item schema.
import { join } from 'node:path'

/** The number of BOT_ITEMS_MIGRATIONS; state-backup-contents.test.ts fails when they differ. */
export const BOT_ITEMS_SCHEMA_VERSION = 8

export function botItemsStoreFile(userDataPath: string): string {
  return join(userDataPath, 'bot-items.sqlite')
}
