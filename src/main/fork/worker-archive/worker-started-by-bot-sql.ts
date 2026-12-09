// Worker archive (BAD-1038): the started-by-bot table's SQL, run only in the fork tables worker
// (BAD-1645). Each row comes with its worker's workspace, which upstream's dispatch row learns later.
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_worker_started_by_bot'
const WORKTREE = `COALESCE(w.worktree_id, CASE WHEN json_valid(w.start_options)
  THEN json_extract(w.start_options, '$.resolvedWorktreeId') END)`

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      dispatch_id TEXT PRIMARY KEY,
      bot_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
}

export const STARTED_BY_BOT_SQL: Record<string, ForkTableSql> = {
  'startedByBot.load': (db) =>
    forkTableExists(db, TABLE)
      ? db
          .prepare(
            `SELECT b.dispatch_id, b.bot_name, ${WORKTREE} AS worktree_id
               FROM ${TABLE} b LEFT JOIN worker_dispatches w ON w.dispatch_id = b.dispatch_id
              ORDER BY b.rowid`
          )
          .all()
      : [],
  /** Answers the worker's workspace when its dispatch row names one already. */
  'startedByBot.record': (db, [dispatchId, botName]) => {
    ensureTable(db)
    db.prepare(`INSERT OR IGNORE INTO ${TABLE} (dispatch_id, bot_name) VALUES (?, ?)`).run(
      String(dispatchId),
      String(botName)
    )
    const row = db
      .prepare(`SELECT ${WORKTREE} AS worktree_id FROM worker_dispatches w WHERE w.dispatch_id = ?`)
      .get(String(dispatchId))
    return typeof row?.worktree_id === 'string' ? row.worktree_id : null
  },
  /** The workspace of each listed worker whose dispatch row names one now. */
  'startedByBot.worktrees': (db, [dispatchIds]) =>
    db
      .prepare(
        `SELECT w.dispatch_id, ${WORKTREE} AS worktree_id FROM worker_dispatches w
          WHERE w.dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify(Array.isArray(dispatchIds) ? dispatchIds : []))
}
