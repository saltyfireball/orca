// Worker archive (FORK.md, BAD-1038): the bot a paired machine says started a worker here. A fork
// table of the orchestration database, created on first use so upstream's schema stays untouched.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { forkRecordCoordinatorChat } from '../service-reply/worker-coordinator'
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import { forkTableWrite, forkTableRead } from '../fork-tables/fork-tables-client'
import { listParentOwnedWorkspaces } from './worker-archive-parent-bot'

type StartedBy = { bot: string; worktreeId: string | null }

// In memory, written through the fork tables queue (BAD-1645).
const started = new ForkKeyedTable<StartedBy>('startedByBot.load', (rows) =>
  loadedRows(rows).map(
    (row) =>
      [
        String(row.dispatch_id),
        {
          bot: String(row.bot_name),
          worktreeId: typeof row.worktree_id === 'string' ? row.worktree_id : null
        }
      ] as const
  )
)

/** Hook (local-worker-start-dispatch.ts): keeps the bot a start named, when it named one, and
 *  (BAD-1222) the coordinator's chat on the machine that started it. */
export function forkRecordStartedByBot(
  dispatchId: string,
  params: { forkStartedByBot?: string | undefined; forkCoordinatorChat?: string | undefined }
): void {
  forkRecordCoordinatorChat(dispatchId, params.forkCoordinatorChat)
  const bot = params.forkStartedByBot
  if (!bot || started.has(dispatchId)) {
    return
  }
  const row: StartedBy = { bot, worktreeId: null }
  started.set(dispatchId, row)
  void forkTableWrite('startedByBot.record', [dispatchId, bot], (worktreeId) => {
    if (typeof worktreeId === 'string') {
      row.worktreeId ??= worktreeId
    }
  })
}

/** Dispatch id to the bot name a paired machine recorded; empty when none was ever recorded. */
export function readStartedByBotNames(): ReadonlyMap<string, string> {
  return new Map([...started.entries()].map(([id, row]) => [id, row.bot]))
}

let refreshing: Promise<void> | null = null

/** A worker's workspace is named on its dispatch row once its start resolves it: read those not
 *  known yet, off the main thread, for the next read. */
function refreshWorktrees(): void {
  const unknown = [...started.entries()].filter(([, row]) => !row.worktreeId).map(([id]) => id)
  if (refreshing || unknown.length === 0) {
    return
  }
  refreshing = forkTableRead('startedByBot.worktrees', [unknown])
    .then((rows) => {
      for (const row of loadedRows(rows)) {
        const known = started.get(String(row.dispatch_id))
        if (known && typeof row.worktree_id === 'string') {
          known.worktreeId = row.worktree_id
        }
      }
    })
    .catch((error: unknown) =>
      console.warn('[worker-archive] reading worker workspaces failed', error)
    )
    .finally(() => {
      refreshing = null
    })
}

/** Tests: resolves once a workspace read started by an earlier call has landed. */
export function forkStartedByBotWorktreesRead(): Promise<void> {
  return refreshing ?? Promise.resolve()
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
  refreshWorktrees()
  for (const row of started.values()) {
    if (row.worktreeId) {
      found.set(row.worktreeId, row.bot)
    }
  }
  return found
}
