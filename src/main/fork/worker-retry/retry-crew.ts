// Worker retry policy (BAD-681, FORK.md): the retry a worker's row shows on the worker island
// above the chat composer (BAD-1394) and in the crew read model, by the row's Dispatch. Called while
// a dock or crew snapshot is built, so it only reads, from the retry rows in memory (BAD-1645).
import type Database from '../../sqlite/sync-database'
import type { ForkCrewRetryState } from '../../../shared/fork/worker-retry-crew'
import { WORKER_RETRY_HOLD_TEXT } from '../../../shared/fork/worker-retry'
import { retryCrewRows, type RetryCrewRow } from './retry-crew-table'

/** Skips that are a retry Orca wanted and could not make; the rest were never retries. */
const GAVE_UP_SKIPS = new Set([
  WORKER_RETRY_HOLD_TEXT.exhausted,
  WORKER_RETRY_HOLD_TEXT['cannot-resume'],
  WORKER_RETRY_HOLD_TEXT['no-coordinator']
])

function endedState(row: RetryCrewRow): ForkCrewRetryState | undefined {
  const base = { attempt: row.attempt, reason: row.reason, side: 'ended' as const }
  switch (row.status) {
    case 'scheduled':
      return { ...base, state: 'waiting', dueAt: row.dueAt }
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
  return handle ? retryOf(dispatchId) : undefined
}

/** The worker that ended first, then the worker a started restart made. */
function retryOf(dispatchId: string): ForkCrewRetryState | undefined {
  const ended = retryCrewRows.get(dispatchId)
  const state = ended && endedState(ended)
  if (state) {
    return state
  }
  const started = retryCrewRows.restartOf(dispatchId)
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
    retries = handle?.db && ids.length > 0 ? retriesOf(ids) : new Map()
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

/** Every listed worker's retry, by the rules of `forkCrewRetryOf`. */
function retriesOf(dispatchIds: readonly string[]): Map<string, ForkCrewRetryState> {
  const found = new Map<string, ForkCrewRetryState>()
  for (const id of new Set(dispatchIds)) {
    const retry = retryOf(id)
    if (retry) {
      found.set(id, retry)
    }
  }
  return found
}
