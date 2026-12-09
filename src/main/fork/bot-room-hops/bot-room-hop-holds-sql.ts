// Bot room hop limit (BAD-801, BAD-844): the hold table's SQL, run only in the fork tables worker
// (BAD-1645).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_bot_room_hop_holds'

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      operation_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      thread_id TEXT,
      root_request_id TEXT NOT NULL,
      root_sequence INTEGER NOT NULL,
      held_after INTEGER NOT NULL,
      hop INTEGER NOT NULL,
      reply_full TEXT NOT NULL,
      reply_saved TEXT NOT NULL,
      targets TEXT NOT NULL,
      held_at INTEGER NOT NULL,
      state TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS fork_bot_room_hop_holds_state
      ON ${TABLE}(state, root_request_id);`)
  // Added by BAD-844 to tables BAD-801 made.
  const columns = new Set(
    db
      .prepare(`PRAGMA table_info(${TABLE})`)
      .all()
      .map((row) => String(row.name))
  )
  if (!columns.has('held_by')) {
    db.exec(`ALTER TABLE ${TABLE} ADD COLUMN held_by TEXT`)
  }
  if (!columns.has('woken')) {
    db.exec(`ALTER TABLE ${TABLE} ADD COLUMN woken INTEGER`)
  }
}

export const HOP_HOLD_SQL: Record<string, ForkTableSql> = {
  'hopHolds.load': (db) => {
    if (!forkTableExists(db, TABLE)) {
      return []
    }
    ensureTable(db)
    return db.prepare(`SELECT * FROM ${TABLE} ORDER BY held_at, rowid`).all()
  },
  /** A replay of the same turn keeps the first. */
  'hopHolds.save': (db, [hold]) => {
    ensureTable(db)
    const row = (hold ?? {}) as Record<string, unknown>
    db.prepare(
      `INSERT OR IGNORE INTO ${TABLE} (operation_id, message_id, group_id, thread_id,
         root_request_id, root_sequence, held_after, hop, held_by, woken, reply_full, reply_saved,
         targets, held_at, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held')`
    ).run(
      String(row.operationId),
      String(row.messageId),
      String(row.groupId),
      typeof row.threadId === 'string' ? row.threadId : null,
      String(row.rootRequestId),
      Number(row.rootSequence),
      Number(row.heldAfter),
      Number(row.hop),
      row.heldBy === 'turns' ? 'turns' : 'hops',
      Number(row.woken ?? 0),
      String(row.replyFull),
      String(row.replySaved),
      JSON.stringify(Array.isArray(row.targets) ? row.targets.map(String) : []),
      Number(row.heldAt)
    )
  },
  /** Main decided the move from `from`; the row follows only from that state. */
  'hopHolds.settle': (db, [operationId, to, from]) => {
    ensureTable(db)
    // How many rows moved: a claim holds only when the row on disk was in `from` too.
    return Number(
      db
        .prepare(`UPDATE ${TABLE} SET state = ? WHERE operation_id = ? AND state = ?`)
        .run(String(to), String(operationId), String(from)).changes
    )
  },
  /** The holds of rooms that are gone. */
  'hopHolds.drop': (db, [operationIds]) => {
    ensureTable(db)
    db.prepare(`DELETE FROM ${TABLE} WHERE operation_id IN (SELECT value FROM json_each(?))`).run(
      JSON.stringify(Array.isArray(operationIds) ? operationIds.map(String) : [])
    )
  }
}
