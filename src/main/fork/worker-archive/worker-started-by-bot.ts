// Worker archive (FORK.md, BAD-1038): the bot a paired machine says started a worker here. A fork
// table of the orchestration database, created on first use so upstream's schema stays untouched.
import type Database from '../../sqlite/sync-database'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { forkRecordCoordinatorChat } from '../service-reply/worker-coordinator'
import { listParentOwnedWorkspaces } from './worker-archive-parent-bot'

const ready = new WeakSet<Database.Database>()

function ensureTable(db: Database.Database): void {
  if (!ready.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS fork_worker_started_by_bot (
      dispatch_id TEXT PRIMARY KEY,
      bot_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    ready.add(db)
  }
}

/** Hook (local-worker-start-dispatch.ts): keeps the bot a start named, when it named one, and
 *  (BAD-1222) the coordinator's chat on the machine that started it. */
export function forkRecordStartedByBot(
  db: Pick<OrchestrationDb, 'db'>,
  dispatchId: string,
  params: { forkStartedByBot?: string | undefined; forkCoordinatorChat?: string | undefined }
): void {
  forkRecordCoordinatorChat(db, dispatchId, params.forkCoordinatorChat)
  if (!params.forkStartedByBot) {
    return
  }
  ensureTable(db.db)
  db.db
    .prepare(
      'INSERT OR IGNORE INTO fork_worker_started_by_bot (dispatch_id, bot_name) VALUES (?, ?)'
    )
    .run(dispatchId, params.forkStartedByBot)
}

/** Dispatch id to the bot name a paired machine recorded; empty when none was ever recorded. */
export function readStartedByBotNames(
  db: Pick<OrchestrationDb, 'db'>
): ReadonlyMap<string, string> {
  try {
    ensureTable(db.db)
    const rows = db.db
      .prepare('SELECT dispatch_id, bot_name FROM fork_worker_started_by_bot')
      .all() as { dispatch_id: string; bot_name: string }[]
    return new Map(rows.map((row) => [row.dispatch_id, row.bot_name]))
  } catch {
    return new Map()
  }
}

/**
 * Workspace id to the bot a paired machine recorded for the worker that made it, and (BAD-1303) to
 * the bot whose home is the parent of a workspace no such worker made.
 */
export function forkRecordedBotsOfWorktrees(
  db: Pick<OrchestrationDb, 'db'> | null,
  store?: Parameters<typeof listParentOwnedWorkspaces>[0]
): ReadonlyMap<string, string> | undefined {
  if (!db) {
    return undefined
  }
  const found = new Map<string, string>()
  for (const owned of listParentOwnedWorkspaces(store, db)) {
    found.set(owned.worktreeId, owned.botName)
  }
  try {
    ensureTable(db.db)
    const rows = db.db
      .prepare(
        `SELECT b.bot_name,
                COALESCE(w.worktree_id, CASE WHEN json_valid(w.start_options)
                  THEN json_extract(w.start_options, '$.resolvedWorktreeId') END) AS worktree_id
           FROM fork_worker_started_by_bot b
           JOIN worker_dispatches w ON w.dispatch_id = b.dispatch_id`
      )
      .all() as { bot_name: string; worktree_id: string | null }[]
    for (const row of rows) {
      if (row.worktree_id) {
        found.set(row.worktree_id, row.bot_name)
      }
    }
  } catch {
    // The recorded workers cannot be read; the parent homes above still name their bots.
  }
  return found
}
