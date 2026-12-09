// Agent profiles (BAD-741): the Task launch table's SQL, run only in the fork tables worker (BAD-1645).
import type Database from '../../sqlite/sync-database'
import { forkTableExists, type ForkTableSql } from '../fork-tables/fork-table-sql-call'

const TABLE = 'fork_task_agent_profiles'
const COLUMNS = ['agent', 'permission_mode', 'account', 'mcp_profile'] as const

function ensureTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      task_id TEXT PRIMARY KEY,
      profile TEXT NOT NULL,
      preamble TEXT NOT NULL
    )`)
  // Tables made before the mode and account were kept get the columns here.
  const have = new Set(
    db
      .prepare(`PRAGMA table_info(${TABLE})`)
      .all()
      .map((column) => String(column.name))
  )
  for (const column of COLUMNS) {
    if (!have.has(column)) {
      db.exec(`ALTER TABLE ${TABLE} ADD COLUMN ${column} TEXT`)
    }
  }
}

export const TASK_LAUNCH_SQL: Record<string, ForkTableSql> = {
  'taskLaunches.load': (db) => {
    if (!forkTableExists(db, TABLE)) {
      return []
    }
    ensureTable(db)
    return db
      .prepare(
        `SELECT task_id, profile, preamble, agent, permission_mode, account, mcp_profile FROM ${TABLE} ORDER BY rowid`
      )
      .all()
  },
  'taskLaunches.save': (db, [taskId, launch]) => {
    ensureTable(db)
    const row = (launch ?? {}) as Record<string, unknown>
    const text = (key: string) => (typeof row[key] === 'string' ? row[key] : null)
    db.prepare(
      `INSERT INTO ${TABLE}
         (task_id, profile, preamble, agent, permission_mode, account, mcp_profile)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET profile = excluded.profile, preamble = excluded.preamble,
         agent = excluded.agent, permission_mode = excluded.permission_mode,
         account = excluded.account, mcp_profile = excluded.mcp_profile`
    ).run(
      String(taskId),
      text('profile') ?? '',
      text('preamble') ?? '',
      text('agent'),
      text('permissionMode'),
      text('account'),
      text('mcpProfile')
    )
  }
}
