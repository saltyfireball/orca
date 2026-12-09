// Group row colors (BAD-1159): the table's SQL, run only in the fork tables worker (BAD-1645).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_bot_group_row_colors'

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      group_id TEXT PRIMARY KEY,
      color TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS fork_bot_group_row_colors_drop AFTER DELETE ON bot_groups
    BEGIN DELETE FROM ${TABLE} WHERE group_id = OLD.id; END;`)
}

export const ROW_COLOR_SQL: Record<string, ForkTableSql> = {
  'rowColors.load': (db) =>
    forkTableExists(db, TABLE)
      ? db.prepare(`SELECT group_id, color FROM ${TABLE} ORDER BY rowid`).all()
      : [],
  'rowColors.set': (db, [groupId, color]) => {
    ensureTable(db)
    if (typeof color === 'string') {
      db.prepare(
        `INSERT INTO ${TABLE}(group_id, color) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET color = excluded.color`
      ).run(String(groupId), color)
    } else {
      db.prepare(`DELETE FROM ${TABLE} WHERE group_id = ?`).run(String(groupId))
    }
  }
}
