// Reopened server workers (BAD-1210): the follow-up table's SQL, run only in the fork tables worker
// (BAD-1645). A row goes with its server Dispatch (a trigger on remote_dispatches).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_remote_follow_ups'

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      dispatch_id  TEXT PRIMARY KEY,
      follow_up_of TEXT NOT NULL,
      task_title   TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_fork_remote_follow_ups_of ON ${TABLE}(follow_up_of);
    CREATE TRIGGER IF NOT EXISTS trg_fork_remote_follow_ups_gone AFTER DELETE ON remote_dispatches
    BEGIN DELETE FROM ${TABLE} WHERE dispatch_id = OLD.dispatch_id; END;`)
}

export const REMOTE_FOLLOW_UP_SQL: Record<string, ForkTableSql> = {
  'remoteFollowUps.load': (db) =>
    forkTableExists(db, TABLE)
      ? db
          .prepare(
            `SELECT f.dispatch_id, f.follow_up_of, f.task_title FROM ${TABLE} f
              JOIN remote_dispatches r ON r.dispatch_id = f.dispatch_id ORDER BY f.rowid`
          )
          .all()
      : [],
  /** A title only fills one that is missing. */
  'remoteFollowUps.note': (db, [dispatchId, followUpOf, taskTitle]) => {
    ensureTable(db)
    db.prepare(
      `INSERT INTO ${TABLE} (dispatch_id, follow_up_of, task_title) VALUES (?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         task_title = COALESCE(${TABLE}.task_title, excluded.task_title)`
    ).run(String(dispatchId), String(followUpOf), typeof taskTitle === 'string' ? taskTitle : null)
  }
}
