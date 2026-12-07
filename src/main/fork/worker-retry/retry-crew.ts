// Worker retry policy (BAD-681, FORK.md): the retry a worker's row shows on the worker island
// above the chat composer (BAD-1394) and in the crew read model, read from the retry table by the
// row's Dispatch. Called while a dock or crew snapshot is built, so it only reads: a database where
// no retry was ever recorded has no table yet, and that is one catalog lookup.
import type Database from '../../sqlite/sync-database'
import type { ForkCrewRetryState } from '../../../shared/fork/worker-retry-crew'
import { WORKER_RETRY_HOLD_TEXT } from '../../../shared/fork/worker-retry'

/** Skips that are a retry Orca wanted and could not make; the rest were never retries. */
const GAVE_UP_SKIPS = new Set([
  WORKER_RETRY_HOLD_TEXT.exhausted,
  WORKER_RETRY_HOLD_TEXT['cannot-resume'],
  WORKER_RETRY_HOLD_TEXT['no-coordinator']
])

type Row = {
  attempt: number
  reason: string
  status: string
  due_at: string
  detail: string | null
}

const present = new WeakSet<Database.Database>()

function hasTable(db: Database.Database): boolean {
  if (present.has(db)) {
    return true
  }
  const found =
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fork_worker_retries'")
      .get() !== undefined
  if (found) {
    present.add(db)
  }
  return found
}

function endedState(row: Row): ForkCrewRetryState | undefined {
  const base = { attempt: row.attempt, reason: row.reason, side: 'ended' as const }
  switch (row.status) {
    case 'scheduled':
      return { ...base, state: 'waiting', dueAt: row.due_at }
    case 'started':
      return { ...base, state: 'restarted' }
    case 'failed':
      return { ...base, state: 'gave-up', ...(row.detail ? { detail: row.detail } : {}) }
    case 'skipped':
      return row.detail && GAVE_UP_SKIPS.has(row.detail)
        ? { ...base, state: 'gave-up', detail: row.detail }
        : undefined
    default:
      return undefined
  }
}

export function forkCrewRetryOf(
  handle: { db: Database.Database } | null,
  dispatchId: string
): ForkCrewRetryState | undefined {
  if (!handle || !hasTable(handle.db)) {
    return undefined
  }
  const columns = 'attempt, reason, status, due_at, detail'
  const ended = handle.db
    .prepare(`SELECT ${columns} FROM fork_worker_retries WHERE dispatch_id = ?`)
    .get(dispatchId) as Row | undefined
  const state = ended && endedState(ended)
  if (state) {
    return state
  }
  const started = handle.db
    .prepare(
      `SELECT ${columns} FROM fork_worker_retries WHERE retry_dispatch_id = ? AND status = 'started'`
    )
    .get(dispatchId) as Row | undefined
  return started
    ? { attempt: started.attempt, reason: started.reason, state: 'restarted', side: 'restart' }
    : undefined
}

/** The hook the crew snapshot calls for each worker row; returns the row. */
export function forkDecorateCrewRetry<Row extends { forkRetry?: ForkCrewRetryState }>(
  row: Row,
  handle: { db: Database.Database } | null,
  dispatchId: string
): Row {
  const retry = forkCrewRetryOf(handle, dispatchId)
  if (retry) {
    row.forkRetry = retry
  }
  return row
}

/** Fork (BAD-1394): the retry field of a worker's row on the worker island above the chat
 *  composer, spread into the row as it is built; empty when the worker has no retry. */
export function forkWorkerDockRetry(
  handle: { db: Database.Database } | null,
  dispatchId: string
): { forkRetry?: ForkCrewRetryState } {
  const retry = forkCrewRetryOf(handle, dispatchId)
  return retry ? { forkRetry: retry } : {}
}

/** Fork (BAD-1478): a bot's chat tree with each of its workers' retries, from the same table as the
 *  worker island's rows, so the bot panel's worker rows on desktop and phone show the island's line.
 *  A worker of a paired server's own Dispatch has no row in this host's table, so it gets none. */
export function forkBotChatTreeRetry<
  Worker extends { dispatchId?: string; forkRetry?: ForkCrewRetryState },
  Chat extends { running: Worker[]; finished: Worker[] },
  Tree extends { chats: Chat[] }
>(tree: Tree, handle: { db: Database.Database } | null): Tree {
  let retries: Map<string, ForkCrewRetryState>
  try {
    const ids = tree.chats.flatMap((chat) =>
      [...chat.running, ...chat.finished].flatMap((worker) =>
        worker.dispatchId ? [worker.dispatchId] : []
      )
    )
    retries = handle?.db && ids.length > 0 ? retriesOf(handle.db, ids) : new Map()
  } catch (error) {
    // A retry read must never hide the bot's chats.
    console.warn('[worker-retry] failed to read retries for the bot chat tree:', error)
    return tree
  }
  if (retries.size === 0) {
    return tree
  }
  const withRetry = (worker: Worker): Worker => {
    const retry = worker.dispatchId ? retries.get(worker.dispatchId) : undefined
    return retry ? { ...worker, forkRetry: retry } : worker
  }
  return {
    ...tree,
    chats: tree.chats.map((chat) => ({
      ...chat,
      running: chat.running.map(withRetry),
      finished: chat.finished.map(withRetry)
    }))
  }
}

/** Every listed worker's retry in one read, by the rules of `forkCrewRetryOf`: the worker that ended
 *  first, then the worker a started restart made. */
function retriesOf(
  db: Database.Database,
  dispatchIds: readonly string[]
): Map<string, ForkCrewRetryState> {
  const found = new Map<string, ForkCrewRetryState>()
  if (!hasTable(db)) {
    return found
  }
  const ids = JSON.stringify([...new Set(dispatchIds)])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns of the fork's own table.
  const rows = db
    .prepare(
      `SELECT dispatch_id, retry_dispatch_id, attempt, reason, status, due_at, detail
         FROM fork_worker_retries
        WHERE dispatch_id IN (SELECT value FROM json_each(?))
           OR (status = 'started' AND retry_dispatch_id IN (SELECT value FROM json_each(?)))`
    )
    .all(ids, ids) as (Row & { dispatch_id: string; retry_dispatch_id: string | null })[]
  const listed = new Set(dispatchIds)
  for (const row of rows) {
    const ended = listed.has(row.dispatch_id) ? endedState(row) : undefined
    if (ended) {
      found.set(row.dispatch_id, ended)
    }
  }
  for (const row of rows) {
    const restart = row.status === 'started' ? row.retry_dispatch_id : null
    if (restart && listed.has(restart) && !found.has(restart)) {
      found.set(restart, {
        attempt: row.attempt,
        reason: row.reason,
        state: 'restarted',
        side: 'restart'
      })
    }
  }
  return found
}
