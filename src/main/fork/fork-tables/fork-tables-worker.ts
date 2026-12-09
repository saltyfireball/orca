// Fork tables (FORK.md "Fork tables off the main thread", BAD-1645): the worker side. The bots DB
// worker hosts it as its `fork` store: its own connection to the orchestration database, where each
// fork store's SQL runs, one call at a time, in the order main sent them.
import Database from '../../sqlite/sync-database'
import { FORK_TABLE_SQL } from './fork-tables-sql'

// Main's own lock wait on this file; a longer one is the client's timeout to report.
const BUSY_TIMEOUT_MS = 5000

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

/** The bots DB worker's `fork` store: never creates the file, which main opens and migrates first. */
export function openForkTables(path: string): {
  call: (op: string, args: readonly unknown[]) => { found: boolean; value?: unknown }
  shrinkMemory: () => void
  dispose: () => void
} {
  const db = new Database(path, { fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
  return {
    call: (op, args) => callForkTableSql(db, op, args),
    shrinkMemory: () => {},
    dispose: () => db.close()
  }
}
