// Fork (BAD-1222): the coordinator chat table's SQL, run only in the fork tables worker (BAD-1645).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_worker_coordinator_chat'

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      dispatch_id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
}

export const COORDINATOR_CHAT_SQL: Record<string, ForkTableSql> = {
  'coordinatorChat.load': (db) =>
    forkTableExists(db, TABLE)
      ? db.prepare(`SELECT dispatch_id, chat_id FROM ${TABLE} ORDER BY rowid`).all()
      : [],
  'coordinatorChat.record': (db, [dispatchId, chat]) => {
    ensureTable(db)
    db.prepare(`INSERT OR IGNORE INTO ${TABLE} (dispatch_id, chat_id) VALUES (?, ?)`).run(
      String(dispatchId),
      String(chat)
    )
  }
}
