// Reopened server workers (FORK.md, BAD-1210): a send to a finished worker a paired server owns
// starts its follow-up there, under a Dispatch and Task this Orca only learns of. This fork table keeps
// which Dispatch each one continues and the Task title the send gave it, so the worker reads as its
// newest Dispatch here, as a local follow-up does. Created on first use; upstream's schema stays untouched.
import type Database from '../../sqlite/sync-database'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { workerTaskTitle } from '../../runtime/orchestration/workers/identity/worker-identity'

/** Follow-ups walked at most, as a local lineage stops. */
const CHAIN_MAX = 100

const ready = new WeakSet<Database.Database>()

function ensureTable(db: Database.Database): void {
  if (ready.has(db)) {
    return
  }
  db.exec(`CREATE TABLE IF NOT EXISTS fork_remote_follow_ups (
      dispatch_id  TEXT PRIMARY KEY,
      follow_up_of TEXT NOT NULL,
      task_title   TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_fork_remote_follow_ups_of ON fork_remote_follow_ups(follow_up_of);
    CREATE TRIGGER IF NOT EXISTS trg_fork_remote_follow_ups_gone AFTER DELETE ON remote_dispatches
    BEGIN DELETE FROM fork_remote_follow_ups WHERE dispatch_id = OLD.dispatch_id; END;`)
  ready.add(db)
}

type Db = OrchestrationDb

/** Records that `dispatchId` (a server Dispatch recorded here) continues `followUpOf`; a title only
 *  fills one that is missing. */
export function noteRemoteFollowUp(
  db: Db,
  dispatchId: string,
  followUpOf: string | null | undefined,
  taskTitle?: string | null
): void {
  if (!followUpOf || followUpOf === dispatchId || !getRemoteDispatch(db, dispatchId)) {
    return
  }
  ensureTable(db.db)
  db.db
    .prepare(
      `INSERT INTO fork_remote_follow_ups (dispatch_id, follow_up_of, task_title) VALUES (?, ?, ?)
       ON CONFLICT(dispatch_id) DO UPDATE SET
         task_title = COALESCE(fork_remote_follow_ups.task_title, excluded.task_title)`
    )
    .run(dispatchId, followUpOf, taskTitle?.trim() || null)
}

function readRow(
  db: Db,
  sql: string,
  id: string
): { dispatch_id: string; follow_up_of: string; task_title: string | null } | undefined {
  try {
    ensureTable(db.db)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each SELECT names exactly these columns.
    return db.db.prepare(sql).get(id) as
      | { dispatch_id: string; follow_up_of: string; task_title: string | null }
      | undefined
  } catch {
    return undefined
  }
}

const COLUMNS = 'dispatch_id, follow_up_of, task_title'

/** The server Dispatch `dispatchId` continues; null when it is no recorded follow-up. */
export function remoteFollowUpOf(db: Db, dispatchId: string): string | null {
  return (
    readRow(db, `SELECT ${COLUMNS} FROM fork_remote_follow_ups WHERE dispatch_id = ?`, dispatchId)
      ?.follow_up_of ?? null
  )
}

/** The newest follow-up of a server Dispatch, following each step's latest; itself when none. */
export function newestRemoteFollowUp(db: Db, dispatchId: string): string {
  const seen = new Set([dispatchId])
  let newest = dispatchId
  for (let step = 0; step < CHAIN_MAX; step++) {
    const next = readRow(
      db,
      `SELECT ${COLUMNS} FROM fork_remote_follow_ups WHERE follow_up_of = ? ORDER BY rowid DESC LIMIT 1`,
      newest
    )?.dispatch_id
    if (!next || seen.has(next)) {
      break
    }
    seen.add(next)
    newest = next
  }
  return newest
}

/** A follow-up's Task title, which only its server holds: the send's subject, else the nearest
 *  earlier step's Task here. Null when neither is known. */
export function remoteFollowUpTitle(db: Db, dispatchId: string): string | null {
  let id: string | null = dispatchId
  const seen = new Set<string>()
  while (id && !seen.has(id) && seen.size < CHAIN_MAX) {
    seen.add(id)
    const row = readRow(
      db,
      `SELECT ${COLUMNS} FROM fork_remote_follow_ups WHERE dispatch_id = ?`,
      id
    )
    const earlier = id === dispatchId ? undefined : getRemoteDispatch(db, id)
    const title = row?.task_title ?? (earlier ? workerTaskTitle(db.getTask(earlier.task_id)) : null)
    if (title) {
      return title
    }
    id = row?.follow_up_of ?? null
  }
  return null
}

/**
 * Hooks for upstream files (FORK.md, BAD-1210), one name so each takes one import line.
 * - `forwarded`: a forwarded call's answer that started a follow-up there (`followUpOf` in it).
 * - `imported`: a server's worker_state item naming the Dispatch it continues.
 * - `mailSender`: a reply by id to mail a server's worker sent goes to that server, which holds the
 *   same message and the worker's terminal.
 */
export const forkRemoteFollowUps = {
  forwarded(db: Db, answer: unknown, values: Record<string, unknown>): void {
    if (!answer || typeof answer !== 'object') {
      return
    }
    const { dispatchId, followUpOf } = answer as Record<string, unknown>
    if (typeof dispatchId === 'string' && typeof followUpOf === 'string') {
      const subject = typeof values.subject === 'string' ? values.subject : null
      noteRemoteFollowUp(db, dispatchId, followUpOf, subject)
    }
  },
  imported(db: Db, dispatch: { id: string; followUpOf?: string | null }): void {
    noteRemoteFollowUp(db, dispatch.id, dispatch.followUpOf)
  },
  mailSender(
    db: Db,
    field: string,
    messageId: string
  ): { conversation_id: string; message_id?: undefined } | undefined {
    // Only reply's `--id`: an ack or a thread naming that mail stays this Orca's.
    if (field !== 'id') {
      return undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT of one TEXT column.
    const row = db.db
      .prepare(
        `SELECT r.conversation_id FROM message_dispatch_provenance p
         JOIN remote_dispatches r ON r.dispatch_id = p.dispatch_id WHERE p.message_id = ?`
      )
      .get(messageId) as { conversation_id: string } | undefined
    return row ? { conversation_id: row.conversation_id } : undefined
  }
}
