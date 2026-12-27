// BAD-1055: worker-stop on a finished dispatch closes the worker's own idle chat, over a real
// orchestration database. The chat host and the stock release are stood in; every rule that picks
// the chat is the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { WorkerTerminalReleaseRuntime } from '../../runtime/orchestration/terminal-authority/release/worker-terminal-release-runtime'

const closeChat = vi.hoisted(() => vi.fn(async () => ({ stopped: true, closeAttempted: true })))
const chat = vi.hoisted(() => ({ session: 'chat-session-1' as string | null }))
vi.mock('../../runtime/agent-session/lifecycle/structured-agent-session-close', () => ({
  closeStructuredAgentSessionChild: closeChat
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ reads: { sessionAgent: () => 'claude' } })
}))
vi.mock('../worker-cleanup/worker-cleanup-release', () => ({
  chatSessionOf: () => chat.session,
  closeThroughStockRelease: vi.fn(async () => [])
}))

import { withFlatParts } from '../flat-runtime.test-fixture'
import { forkCloseSettledWorkerAgent } from './settled-worker-agent-close'

let db: OrchestrationDb
let inTurn = false
const runtime = withFlatParts({
  isWorkerAgentInTurn: () => inTurn
}) as unknown as WorkerTerminalReleaseRuntime

function resource(over: { ownership?: string; release?: string; reason?: string }): void {
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, pane_key,
          ownership_state, release_state, retained_reason, created_at)
       VALUES ('r1', 'd1', 'd1', 'repo::/wt/a', 'chat-handle', 'tab:1', ?, ?, ?, '2026-01-02 02:00:00')`
    )
    .run(over.ownership ?? 'owned', over.release ?? 'released', over.reason ?? null)
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  db.db.exec('PRAGMA foreign_keys = OFF')
  inTurn = false
  chat.session = 'chat-session-1'
  closeChat.mockClear()
})

afterEach(() => {
  db.close()
})

describe('a finished worker whose chat is still open', () => {
  it('closes an idle chat whose resource already moved on', async () => {
    resource({ release: 'released' })
    expect(await forkCloseSettledWorkerAgent(runtime, db, 'd1', 'succeeded')).toEqual({
      dispatchId: 'd1',
      state: 'succeeded',
      alreadySettled: true,
      processAction: 'closed_agent_terminal'
    })
    expect(closeChat).toHaveBeenCalledWith('chat-session-1', {
      evictedBy: 'fork-worker-stop-settled',
      runtime
    })
  })

  it('leaves a busy chat, a kept one, a taken-over one, an unfinished worker and a worker with no chat alone', async () => {
    resource({ release: 'released' })
    inTurn = true
    expect(await forkCloseSettledWorkerAgent(runtime, db, 'd1', 'succeeded')).toBeNull()
    inTurn = false
    expect(await forkCloseSettledWorkerAgent(runtime, db, 'd1', 'running')).toBeNull()
    chat.session = null
    expect(await forkCloseSettledWorkerAgent(runtime, db, 'd1', 'succeeded')).toBeNull()
    expect(closeChat).not.toHaveBeenCalled()

    db.db.exec('DELETE FROM worker_terminal_resources')
    chat.session = 'chat-session-1'
    resource({ release: 'retained', reason: 'user_kept' })
    expect(await forkCloseSettledWorkerAgent(runtime, db, 'd1', 'succeeded')).toBeNull()
    db.db.exec('DELETE FROM worker_terminal_resources')
    resource({ ownership: 'user_owned', release: 'released' })
    expect(await forkCloseSettledWorkerAgent(runtime, db, 'd1', 'succeeded')).toBeNull()
    expect(closeChat).not.toHaveBeenCalled()
  })
})
