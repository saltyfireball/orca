// Reopened server workers (FORK.md, BAD-1210): a send to a finished worker a paired server owns
// starts its follow-up there, under a Dispatch and Task this Orca only learns of. This fork table keeps
// which Dispatch each one continues and the Task title the send gave it, so the worker reads as its
// newest Dispatch here, as a local follow-up does. Created on first use; upstream's schema stays untouched.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { workerTaskTitle } from '../../runtime/orchestration/workers/identity/worker-identity'
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import { forkTableWrite } from '../fork-tables/fork-tables-client'

/** Follow-ups walked at most, as a local lineage stops. */
const CHAIN_MAX = 100

type Db = OrchestrationDb
type FollowUp = { followUpOf: string; taskTitle: string | null }

// In memory, written through the fork tables queue (BAD-1645). A row whose server Dispatch was
// deleted goes from the file with it (a trigger) and from memory at the next start. Only an
// orchestration reset deletes them, all at once, and their ids never come back, so no read meets one.
const followUps = new ForkKeyedTable<FollowUp>('remoteFollowUps.load', (rows) =>
  loadedRows(rows).map(
    (row) =>
      [
        String(row.dispatch_id),
        {
          followUpOf: String(row.follow_up_of),
          taskTitle: typeof row.task_title === 'string' ? row.task_title : null
        }
      ] as const
  )
)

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
  const title = taskTitle?.trim() || null
  const known = followUps.get(dispatchId)
  followUps.set(dispatchId, {
    followUpOf: known?.followUpOf ?? followUpOf,
    taskTitle: known?.taskTitle ?? title
  })
  void forkTableWrite('remoteFollowUps.note', [dispatchId, followUpOf, title])
}

/** The server Dispatch `dispatchId` continues; null when it is no recorded follow-up. */
export function remoteFollowUpOf(_db: Db, dispatchId: string): string | null {
  return followUps.get(dispatchId)?.followUpOf ?? null
}

/** The latest recorded follow-up of `dispatchId`. */
function latestFollowUp(dispatchId: string): string | undefined {
  let latest: string | undefined
  for (const [id, row] of followUps.entries()) {
    if (row.followUpOf === dispatchId) {
      latest = id
    }
  }
  return latest
}

/** The newest follow-up of a server Dispatch, following each step's latest; itself when none. */
export function newestRemoteFollowUp(_db: Db, dispatchId: string): string {
  const seen = new Set([dispatchId])
  let newest = dispatchId
  for (let step = 0; step < CHAIN_MAX; step++) {
    const next = latestFollowUp(newest)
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
    const row = followUps.get(id)
    const earlier = id === dispatchId ? undefined : getRemoteDispatch(db, id)
    const title =
      row?.taskTitle ?? (earlier ? workerTaskTitle(db.tasks.getTask(earlier.task_id)) : null)
    if (title) {
      return title
    }
    id = row?.followUpOf ?? null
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
