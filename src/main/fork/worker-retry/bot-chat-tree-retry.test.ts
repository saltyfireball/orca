// BAD-1478 (BAD-681's retry line in the bot panel): a bot's chat tree carries each of its workers'
// automatic retries, read from the same table as the worker island's rows (BAD-1394). A real
// orchestration database, the retry store the retry policy writes through and the real tree read, then
// the parse a desktop or phone applies to the host's answer; a change to a retry tells the bots.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import { BotChatTreeReadSchema } from '../../../shared/bots/chat-tree/bot-chat-tree-schema'
import type { BotChatTreeWorker } from '../../../shared/bots/chat-tree/bot-chat-tree'
import { WORKER_RETRY_HOLD_TEXT } from '../../../shared/fork/worker-retry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { readBotChatTree, type BotChatTreeHost } from '../../bots/chat-tree/bot-chat-tree-host'
import { recordRetry, recordSkippedRetry, settleRetry } from './retry-store'

const CHAT = testOrcaSessionId('parent-chat')
const REASON = 'the provider returned an overloaded error'

let dir: string
let db: OrchestrationDb
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-tree-retry-'))
  db = new OrchestrationDb(join(dir, 'orchestration.db'))
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A settled, failed Dispatch the bot's chat started; its worker ran in `worktreeId`. */
function endedWorker(name: string): { dispatchId: string; taskId: string } {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: name })
  const dispatch = db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(testOrcaSessionId(name)),
    creator: { kind: 'session', orcaSessionId: CHAT },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  db.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'stopped', ?)"
    )
    .run(dispatch.id, `wt-${name}`)
  db.dispatchCompletion.failDispatch(dispatch.id, 'stopped')
  return { dispatchId: dispatch.id, taskId: task.id }
}

const parentChatLink: ExternalConversationLink = {
  source: 'slack',
  externalId: 'x',
  sessionId: CHAT,
  agent: 'codex',
  paneKey: chatPaneKey(CHAT),
  createdAt: 0
}

/** The bot's tree as the host builds it, parsed as a client parses the answer. */
async function workers(): Promise<Map<string, BotChatTreeWorker>> {
  const bot = makeTestBot()
  const host: BotChatTreeHost = {
    bots: () => [bot],
    externalConversations: () => [parentChatLink],
    chatTabs: async () => [],
    statusRows: () => [],
    automations: () => [],
    automationRuns: () => new Map(),
    recordedWorkers: async () => [],
    sessionRecords: async () => null,
    db: () => db,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
  }
  const tree = BotChatTreeReadSchema.parse(
    JSON.parse(JSON.stringify(await readBotChatTree(host, { botId: bot.id })))
  )
  const rows = tree.chats.flatMap((chat) => [...chat.running, ...chat.finished])
  return new Map(rows.map((row) => [row.dispatchId ?? row.key, row]))
}

describe("a bot's worker rows carry the retry line", () => {
  it('shows a waiting retry, the restart and a retry Orca gave up on', async () => {
    const first = endedWorker('importer')
    const dueAtMs = Date.parse('2026-12-05T14:05:00Z')
    recordRetry(db, {
      taskId: first.taskId,
      runId: null,
      dispatchId: first.dispatchId,
      attempt: 1,
      reason: REASON,
      dueAtMs
    })
    expect((await workers()).get(first.dispatchId)?.forkRetry).toEqual({
      attempt: 1,
      reason: REASON,
      state: 'waiting',
      side: 'ended',
      dueAt: new Date(dueAtMs).toISOString()
    })

    const restart = endedWorker('importer-retry-1')
    settleRetry(db, first.dispatchId, 'started', { retryDispatchId: restart.dispatchId })
    recordSkippedRetry(db, {
      taskId: restart.taskId,
      runId: null,
      dispatchId: restart.dispatchId,
      attempt: 2,
      reason: REASON,
      detail: WORKER_RETRY_HOLD_TEXT.exhausted
    })
    const rows = await workers()
    expect(rows.get(first.dispatchId)?.forkRetry).toMatchObject({
      state: 'restarted',
      side: 'ended'
    })
    expect(rows.get(restart.dispatchId)?.forkRetry).toEqual({
      attempt: 2,
      reason: REASON,
      state: 'gave-up',
      side: 'ended',
      detail: WORKER_RETRY_HOLD_TEXT.exhausted
    })
  })

  it('shows none for a worker that never retried, or whose skip was never a retry', async () => {
    const plain = endedWorker('notes-writer')
    // No retry was ever recorded: the table does not exist yet.
    expect((await workers()).get(plain.dispatchId)).not.toHaveProperty('forkRetry')

    const closed = endedWorker('folder-tidier')
    recordSkippedRetry(db, {
      taskId: closed.taskId,
      runId: null,
      dispatchId: closed.dispatchId,
      attempt: 1,
      reason: REASON,
      detail: WORKER_RETRY_HOLD_TEXT['not-transient']
    })
    const rows = await workers()
    expect(rows.get(plain.dispatchId)).not.toHaveProperty('forkRetry')
    expect(rows.get(closed.dispatchId)).not.toHaveProperty('forkRetry')
  })

  it("tells the worker's bots when its retry changes, as a note that keeps its record cached", () => {
    const first = endedWorker('importer')
    const listener = vi.fn()
    db.workerStatusListener = listener
    recordRetry(db, {
      taskId: first.taskId,
      runId: null,
      dispatchId: first.dispatchId,
      attempt: 1,
      reason: REASON,
      dueAtMs: Date.parse('2026-12-05T14:05:00Z')
    })
    expect(listener).toHaveBeenCalledWith(first.dispatchId, 'progress')
  })
})
