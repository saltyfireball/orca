// Fork (BAD-1222): the service mail route table's SQL, run only in the fork tables worker (BAD-1645).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_service_mail_routes'

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      message_id TEXT PRIMARY KEY,
      reply_to TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
}

export const SERVICE_MAIL_ROUTE_SQL: Record<string, ForkTableSql> = {
  'serviceMailRoutes.load': (db) =>
    forkTableExists(db, TABLE)
      ? db.prepare(`SELECT message_id, reply_to FROM ${TABLE} ORDER BY rowid`).all()
      : [],
  'serviceMailRoutes.record': (db, [messageId, replyTo]) => {
    ensureTable(db)
    db.prepare(`INSERT OR IGNORE INTO ${TABLE} (message_id, reply_to) VALUES (?, ?)`).run(
      String(messageId),
      String(replyTo)
    )
  }
}
