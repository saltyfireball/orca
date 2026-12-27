// BAD-1031 (FORK.md "Worker archive"): `orca orchestration worker-stop` on a dispatch that already
// finished used to answer `processAction=none` and leave the worker's idle agent open, so nothing
// could close it and a bot's own removal of the workspace stayed refused (agent-running). Now the
// agent of a finished (succeeded or failed) dispatch closes through the stock release path, as the
// worker cleanup closes it, when it is still owned by that dispatch, not kept open and not in a
// turn. A busy, kept or handed-over agent is left alone and the answer is as before.
// BAD-1055: a chat whose resource row already moved on (released or release pending) can still be
// open, because a closed row does not close the chat; the finished worker's own chat that is open and
// idle now closes directly, whoever used it after the worker finished.
import type { WorkerStopReceipt } from '../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { WorkerTerminalReleaseRuntime } from '../../runtime/orchestration/terminal-authority/release/worker-terminal-release-runtime'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatSessionOf, closeThroughStockRelease } from '../worker-cleanup/worker-cleanup-release'

const FINISHED = new Set(['succeeded', 'failed'])
const MOVED_ON = new Set(['released', 'requested', 'releasing', 'unknown'])

/** The receipt for a settled dispatch after its idle agent closed; null when it did not. */
export async function forkCloseSettledWorkerAgent(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  state: string
): Promise<WorkerStopReceipt | null> {
  try {
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
    if (!FINISHED.has(state) || !resource || runtime.parts.workers.isWorkerAgentInTurn(resource)) {
      return null
    }
    if (
      (resource.ownership_state === 'owned' || resource.ownership_state === 'released') &&
      MOVED_ON.has(resource.release_state)
    ) {
      return await closeOpenChat(runtime, db, dispatchId, state, resource.terminal_handle)
    }
    if (resource.ownership_state !== 'owned' || resource.release_state !== 'not_requested') {
      return null
    }
    const closed = await closeThroughStockRelease(runtime, db, [
      {
        resourceId: resource.id,
        dispatchId,
        paneKey: resource.pane_key,
        terminalHandle: resource.terminal_handle,
        worktreeId: resource.worktree_id,
        doneAtMs: Date.now(),
        unreadReport: false,
        pendingQuestion: false
      }
    ])
    return closed.length > 0
      ? { dispatchId, state, alreadySettled: true, processAction: 'closed_agent_terminal' }
      : null
  } catch (error) {
    console.warn('[fork worker-stop] could not close a finished worker agent', error)
    return null
  }
}

async function closeOpenChat(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  state: string,
  handle: string
): Promise<WorkerStopReceipt | null> {
  const sessionId = chatSessionOf(handle, db)
  // An idle chat with no provider child attached (after a restart) is still an open tab.
  if (!sessionId || !getStructuredAgentSessionHost()?.reads.sessionAgent(sessionId)) {
    return null
  }
  const closed = await closeStructuredAgentSessionChild(sessionId, {
    evictedBy: 'fork-worker-stop-settled',
    runtime
  })
  return closed.stopped
    ? { dispatchId, state, alreadySettled: true, processAction: 'closed_agent_terminal' }
    : null
}
