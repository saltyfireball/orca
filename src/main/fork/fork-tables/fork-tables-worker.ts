// Fork tables (FORK.md "Fork tables off the main thread", BAD-1645): the worker side. The bots DB
// worker hosts it as its `fork` store: its own connection to the orchestration database, where each
// fork store's SQL runs, one call at a time, in the order main sent them.
import Database from '../../sqlite/sync-database'
import { statSync } from 'node:fs'
import { isSqliteCorruption } from '../../sqlite/sqlite-read-failure'
import { FORK_TABLE_SQL } from './fork-tables-sql'

// Main's own lock wait on this file; a longer one is the client's timeout to report.
const BUSY_TIMEOUT_MS = 5000
// Torn pages may fail only at a query, with the code in the message alone.
const UNUSABLE =
  /SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database|database disk image is malformed/i

/** Runs one named fork store call on `db`; `found` is false for a name no store has. */
export function callForkTableSql(
  db: Database,
  op: string,
  args: readonly unknown[]
): { found: boolean; value?: unknown } {
  if (!Object.hasOwn(FORK_TABLE_SQL, op)) {
    return { found: false }
  }
  return { found: true, value: FORK_TABLE_SQL[op](db, args) }
}

/** The file now at `path`, by device, inode and birth: a set-aside (BAD-1866) puts a new one there. */
function fileIdentity(path: string): string | null {
  try {
    const stat = statSync(path)
    return `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
  } catch {
    return null
  }
}

/** The bots DB worker's `fork` store: never creates the file, which main opens and migrates first.
 *  BAD-1866: the connection follows the file at `path`. One that read an unreadable file is closed,
 *  so it holds no handle while main sets that file aside, and a file put in its place is opened
 *  anew, where the connection opened at the start would keep writing to the old one. */
export function openForkTables(path: string): {
  call: (op: string, args: readonly unknown[]) => { found: boolean; value?: unknown }
  shrinkMemory: () => void
  dispose: () => void
} {
  let db: Database | null = null
  let opened: string | null = null
  const close = (): void => {
    db?.close()
    db = null
  }
  const current = (): Database => {
    const identity = fileIdentity(path)
    if (db && identity !== opened) {
      close()
    }
    if (!db) {
      db = new Database(path, { fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
      opened = identity
    }
    return db
  }
  return {
    call: (op, args) => {
      const handle = current()
      try {
        return callForkTableSql(handle, op, args)
      } catch (error) {
        if (isSqliteCorruption(error) || UNUSABLE.test(String(error))) {
          close()
        }
        throw error
      }
    },
    shrinkMemory: () => {},
    dispose: close
  }
}
