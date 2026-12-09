// Pause all over bot room hand-offs (BAD-818): the hold table's SQL, run only in the fork tables
// worker (BAD-1645).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_pause_all_room_holds'

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      operation_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      reply_full TEXT NOT NULL,
      reply_saved TEXT NOT NULL,
      held_at INTEGER NOT NULL,
      state TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS fork_pause_all_room_holds_state
      ON ${TABLE}(state, held_at);`)
}

export const PAUSE_ALL_ROOM_HOLD_SQL: Record<string, ForkTableSql> = {
  'pauseAllRoomHolds.load': (db) =>
    forkTableExists(db, TABLE)
      ? db.prepare(`SELECT * FROM ${TABLE} ORDER BY held_at, rowid`).all()
      : [],
  /** A replay of the same turn keeps the first. */
  'pauseAllRoomHolds.hold': (db, [hold]) => {
    ensureTable(db)
    const row = (hold ?? {}) as Record<string, unknown>
    db.prepare(
      `INSERT OR IGNORE INTO ${TABLE} (operation_id, message_id, group_id, reply_full, reply_saved,
         held_at, state) VALUES (?, ?, ?, ?, ?, ?, 'held')`
    ).run(
      String(row.operationId),
      String(row.messageId),
      String(row.groupId),
      String(row.replyFull),
      String(row.replySaved),
      Number(row.heldAt)
    )
  },
  /** Main decided the move from `from`; the row follows only from that state. */
  'pauseAllRoomHolds.settle': (db, [operationId, to, from]) => {
    ensureTable(db)
    // How many rows moved: a claim holds only when the row on disk was in `from` too.
    return Number(
      db
        .prepare(`UPDATE ${TABLE} SET state = ? WHERE operation_id = ? AND state = ?`)
        .run(String(to), String(operationId), String(from)).changes
    )
  }
}
