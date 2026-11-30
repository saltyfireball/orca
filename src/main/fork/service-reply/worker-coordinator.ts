// Fork (BAD-1222): who coordinates a worker here. A Run coordinated from a paired machine names its
// coordinator only as `peer:peerconv_...`, so the start carries the coordinator's chat (and bot,
// BAD-1038) and this computer keeps the chat in a fork table, created on first use.
import type Database from '../../sqlite/sync-database'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

const ready = new WeakSet<Database.Database>()

function ensureTable(db: Database.Database): void {
  if (!ready.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS fork_worker_coordinator_chat (
      dispatch_id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`)
    ready.add(db)
  }
}

/** Keeps the coordinator chat a start from a paired machine named. */
export function forkRecordCoordinatorChat(
  db: Pick<OrchestrationDb, 'db'>,
  dispatchId: string,
  chat: string | undefined
): void {
  if (!chat) {
    return
  }
  ensureTable(db.db)
  db.db
    .prepare(
      'INSERT OR IGNORE INTO fork_worker_coordinator_chat (dispatch_id, chat_id) VALUES (?, ?)'
    )
    .run(dispatchId, chat)
}

/** The coordinator chat a paired machine's start carried for that Dispatch. */
export function recordedCoordinatorChat(
  db: Pick<OrchestrationDb, 'db'>,
  dispatchId: string
): string | undefined {
  ensureTable(db.db)
  const row = db.db
    .prepare('SELECT chat_id FROM fork_worker_coordinator_chat WHERE dispatch_id = ?')
    .get(dispatchId) as { chat_id: string } | undefined
  return row?.chat_id
}
