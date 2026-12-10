// Orchestration write lock (FORK.md "Orchestration writes wait for the write lock", BAD-1691).
// Since BAD-1645 the fork tables worker has its own connection that writes to the orchestration
// database. Upstream opens most of its writes with a top-level SAVEPOINT, a deferred transaction
// that reads before it writes. SQLite runs the busy handler only for a connection that has no read
// transaction yet, so that read-then-write fails at once with "database is locked" while the other
// connection writes, whatever busy_timeout says. Taking the write lock as the SAVEPOINT opens
// waits as BEGIN IMMEDIATE does, and a lock held past the busy wait fails naming what holds it.
import type Database from '../../sqlite/sync-database'
import { isTransientSqliteContention } from '../../sqlite/sqlite-read-failure'
import { forkTableWritesInFlight } from '../fork-tables/fork-tables-client'

const TOP_LEVEL_SAVEPOINT = /^\s*SAVEPOINT\s+([A-Za-z_][A-Za-z0-9_]*)\s*;?\s*$/i
// Savepoints that only read the main database (they write TEMP tables) and pin a snapshot other
// connections must still commit past: they stay deferred and never hold the write lock.
const READ_ONLY_SAVEPOINTS = new Set(['orchestration_presentation_source'])
// A write that changes no row: it takes the write lock (and waits for it) and commits nothing.
const TAKE_WRITE_LOCK = 'DELETE FROM runs WHERE 0'

function lockError(label: string, error: unknown): Error {
  const writes = forkTableWritesInFlight()
  const holder =
    writes.length > 0
      ? `the fork tables worker was writing ${writes.join(', ')}`
      : 'no fork tables write was in flight, so another connection to the file held it'
  const cause = error instanceof Error ? error : new Error(String(error))
  const described = new Error(
    `database is locked: ${label} stayed locked past its busy wait while a write opened (${holder}).`,
    { cause }
  )
  // Kept so callers still read it as SQLite contention.
  return Object.assign(described, {
    code: (cause as { code?: unknown }).code,
    errcode: (cause as { errcode?: unknown }).errcode
  })
}

/** Makes `db`'s top-level SAVEPOINTs take the write lock as they open; returns `db`. */
export function lockAtSavepoints(db: Database, label: string): Database {
  const exec = db.exec.bind(db)
  db.exec = (sql: string): void => {
    const name = db.isTransaction ? undefined : TOP_LEVEL_SAVEPOINT.exec(sql)?.[1]
    const opens = name !== undefined && !READ_ONLY_SAVEPOINTS.has(name)
    exec(sql)
    if (!opens) {
      return
    }
    try {
      db.prepare(TAKE_WRITE_LOCK).run()
    } catch (error) {
      // The savepoint is the whole transaction: end it, so the caller's own rollback finds none.
      if (db.isTransaction) {
        exec('ROLLBACK')
      }
      if (isTransientSqliteContention(error)) {
        throw lockError(label, error)
      }
      // Before the schema exists (a new file's first migration) there is no runs table to lock
      // through; nothing else writes to the file yet, so the deferred transaction is safe.
      if (/no such table/i.test(error instanceof Error ? error.message : String(error))) {
        exec(sql)
        return
      }
      throw error
    }
  }
  return db
}
