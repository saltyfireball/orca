// BAD-2358 (FORK.md "Backup of Orca's own state"): a new table, column, setting or credential store must be
// decided before it can be backed up. What it catches: a token that starts to go to another disk unseen.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { ensureKeptWaitingAsks } from '../../bots/items/bot-item-waiting-ask-keep'
import { BOT_ITEMS_SCHEMA_VERSION } from '../../bots/items/bot-items-store-path'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from '../../bots/items/bot-items-schema'
import { openJournalDomainDatabase } from '../../native-chat/agent-session-journal/database/journal-domain-database'
import { MARKERS } from '#shared/fork/settings-catalog/settings-access-markers'
import {
  FORK_SETTINGS_NEEDS_PERSON_KEYS,
  FORK_SETTINGS_READ_ONLY_KEYS,
  FORK_SETTINGS_SECRET_KEYS
} from '#shared/fork/settings-catalog/settings-access'
import { FORK_SETTINGS_REVIEWED_WRITABLE } from '#shared/fork/settings-catalog/settings-reviewed-writable'
import { databaseTables } from './state-backup-database'
import { LEFT_OUT_SECRET_STORES } from './state-backup-left-out.test-fixture'
import { isBackedUpSetting, LEFT_OUT_SETTINGS } from './state-backup-profile'
import { KEPT_CHAT_TABLES, KEPT_ITEM_TABLES, type KeptTables } from './state-backup-tables'

/** What the app's schema has and the list does not say, as TABLE or TABLE.COLUMN. */
function undecided(db: Database.Database, kept: KeptTables): string[] {
  return databaseTables(db).flatMap(({ name, columns }) => {
    const decision = kept[name]
    if (decision === undefined) {
      return [name]
    }
    const known = decision?.split(' ')
    return known
      ? columns
          .filter((column) => !known.includes(column.name))
          .map((column) => `${name}.${column.name}`)
      : []
  })
}

it('decides every table and column of the chat and item databases', () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-backup-schema-'))
  const chats = openJournalDomainDatabase(join(folder, 'chats.db')).db
  const items = new Database(join(folder, 'items.db'))
  try {
    migrateBotItems(items)
    ensureKeptWaitingAsks(items)
    expect(undecided(chats, KEPT_CHAT_TABLES)).toEqual([])
    expect(undecided(items, KEPT_ITEM_TABLES)).toEqual([])
    // A restore refuses a backup with more than this many.
    expect(BOT_ITEMS_SCHEMA_VERSION).toBe(BOT_ITEMS_MIGRATIONS.length)
  } finally {
    chats.close()
    items.close()
    rmSync(folder, { recursive: true, force: true })
  }
})

it('decides every setting, and keeps none that holds a credential', () => {
  const all = [
    ...FORK_SETTINGS_REVIEWED_WRITABLE.flatMap((group) => group.keys),
    ...FORK_SETTINGS_NEEDS_PERSON_KEYS,
    ...FORK_SETTINGS_READ_ONLY_KEYS,
    ...MARKERS
  ]
  const leftOut: readonly string[] = LEFT_OUT_SETTINGS
  expect(all.filter((key) => isBackedUpSetting(key) === leftOut.includes(key))).toEqual([])
  expect(FORK_SETTINGS_SECRET_KEYS.filter(isBackedUpSetting)).toEqual([])
})

it('knows every module that seals a value or writes an owner-only file', () => {
  const root = resolve(import.meta.dirname, '../../../..')
  const writes =
    /\b(encryptString|encryptStringAsync|sealAsync|writeSecure\w*|writeForkSecure\w*|writeDurableSecure\w*)\(/
  const found = ['src/main', 'src/shared'].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true })
      .map((name) => `${folder}/${String(name).replaceAll('\\', '/')}`)
      .filter((name) => name.endsWith('.ts') && !/test|__fixtures__|\/testing\//.test(name))
      .filter((name) => writes.test(readFileSync(join(root, name), 'utf8')))
  )
  expect(found.sort()).toEqual([...LEFT_OUT_SECRET_STORES].sort())
})
