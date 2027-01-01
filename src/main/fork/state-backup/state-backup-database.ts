// BAD-2358: one database as the backup holds it. Runs on the backup's worker thread.
import { rmSync } from 'node:fs'
import Database from '../../sqlite/sync-database'
import { NewerBackupError } from './state-backup-file'
import type { KeptTables } from './state-backup-tables'

const BUSY_MS = 5_000
/** Every page in one step. SQLite starts a stepped copy again at each write of another connection, so
 *  with chats running it would never end. Readers and writers go on beside one long step. */
const ALL_PAGES = 0x7fffffff

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

/** SQLite's own online backup; the file is written elsewhere on this disk and never read as a copy. */
export async function snapshotDatabase(source: string, target: string): Promise<void> {
  const db = new Database(source, { readonly: true, fileMustExist: true, timeout: BUSY_MS })
  try {
    await db.backup(target, { rate: ALL_PAGES })
  } finally {
    db.close()
  }
}

type SchemaRow = { name: string; columns: { name: string; required: boolean }[] }

export function databaseTables(db: Database.Database): SchemaRow[] {
  return db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map(({ name }) => ({
      name: String(name),
      // hidden 2 and 3 are generated columns: they follow the others.
      columns: db
        .prepare(
          'SELECT name, "notnull" AS needed, pk FROM pragma_table_xinfo(?) WHERE hidden NOT IN (2, 3)'
        )
        .all(String(name))
        .map((column) => ({
          name: String(column.name),
          required: Number(column.needed) !== 0 || Number(column.pk) !== 0
        }))
    }))
}

/** Empties everything the list does not keep, then writes what is left to a new file: a deleted row
 *  would still be readable in the free pages of the old one. Takes the snapshot with it. */
export function keepOnly(
  snapshot: string,
  target: string,
  kept: KeptTables,
  alsoRun: readonly string[] = []
): void {
  const db = new Database(snapshot, { fileMustExist: true })
  try {
    db.pragma('journal_mode = DELETE')
    db.pragma('foreign_keys = OFF')
    db.exec('BEGIN')
    for (const table of databaseTables(db)) {
      const columns = kept[table.name]?.split(' ')
      if (!columns) {
        db.exec(`DELETE FROM ${quoted(table.name)}`)
        continue
      }
      const unknown = table.columns.filter((column) => !columns.includes(column.name))
      const required = unknown.find((column) => column.required)
      if (required) {
        throw new Error(`The backup does not know ${table.name}.${required.name}`)
      }
      if (unknown.length > 0) {
        db.exec(
          `UPDATE ${quoted(table.name)} SET ${unknown.map(({ name }) => `${quoted(name)} = NULL`).join(', ')}`
        )
      }
    }
    alsoRun.forEach((sql) => db.exec(sql))
    db.exec('COMMIT')
    db.prepare('VACUUM INTO ?').run(target)
  } finally {
    db.close()
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    rmSync(`${snapshot}${suffix}`, { force: true })
  }
}

/** Opens a restored file before it is used: it must be whole and no newer than this Orca reads. */
export function checkDatabase(path: string, newestVersion: number | null): void {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    if (db.pragma('quick_check(1)', { simple: true }) !== 'ok') {
      throw new Error('A database in this backup is damaged')
    }
    if (
      newestVersion !== null &&
      Number(db.pragma('user_version', { simple: true })) > newestVersion
    ) {
      throw new NewerBackupError()
    }
  } finally {
    db.close()
  }
}
