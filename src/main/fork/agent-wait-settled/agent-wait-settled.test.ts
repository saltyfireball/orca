// Fork (BAD-1828): `orca agent wait --until settled` through the real `agent.wait` RPC, a real
// orchestration database and a scripted chat: done only after the chat's turn, every worker it
// started (here or on a paired server) and the turn their reports start have ended.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSendResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { ForkAgentWaitSettledResult } from '../../../shared/fork/agent-wait-settled'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcResponse } from '../../runtime/rpc/core'
import { AGENT_CONVERSATION_METHODS } from '../../runtime/rpc/methods/agent-conversations/agent-conversation-methods'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  CHAT,
  liveTurn,
  writeTurn
} from '../../runtime/agent-conversations/agent-conversation-send-wait-turns.test-fixture'
import { FORK_SETTLE_QUIET_MS } from './agent-wait-settled'

const ADDRESS = `orca_session_id:${CHAT}`
const REQUEST = '5e7a1c2d-3b4f-4a6e-9c8d-0f1e2a3b4c5d'
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

function resultOf<T>(response: RpcResponse): T {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call names the method whose result type it reads
  return response.result as T
}

async function start() {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-settle-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const dispatch = (method: string, params: unknown, extra: Record<string, unknown> = {}) =>
    dispatcher.dispatch({ id: `rpc-${++rpc}`, authToken: 'test-token', method, params, ...extra })
  const wait = async (timeoutMs: number, until?: 'settled'): Promise<ForkAgentWaitSettledResult> =>
    resultOf<ForkAgentWaitSettledResult>(
      await dispatch('agent.wait', { requestId: REQUEST, timeoutMs, ...(until ? { until } : {}) })
    )
  /** The coordinator takes one `agent send`, runs its turn and starts nothing else yet. */
  const sendAndRun = async (): Promise<void> => {
    const sent = resultOf<AgentSendResult>(
      await dispatch(
        'agent.send',
        { id: ADDRESS, text: 'start two workers' },
        {
          orchestrationRequestId: REQUEST
        }
      )
    )
    if (sent.status !== 'accepted') {
      throw new Error(`send refused: ${sent.message}`)
    }
    const operationId = sent.receipt.chat.operationId
    await eventually(async () =>
      expect((await current.submission(operationId))?.handedOverAt).toBeDefined()
    )
    await current.settleAccepted(operationId, 'coordinator-turn')
    await writeTurn(current, operationId, 'coordinator-turn', 'running')
    turnOf = operationId
  }
  let turnOf = ''
  const endTurn = () => writeTurn(current, turnOf, 'coordinator-turn', 'completed', 'success')
  return { ...state, rig: current, wait, sendAndRun, endTurn }
}

/** A Run the chat coordinates, with one started worker per title. */
function startWorkers(db: OrchestrationDb, titles: string[]) {
  const run = db.runs.createRun({
    objective: 'two workers',
    coordinatorHandle: ADDRESS,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT
  })
  return titles.map((title) => {
    const task = db.tasks.createTask({ runId: run.id, spec: title, taskTitle: title })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: `worker-${title}`,
      creator: { kind: 'session', orcaSessionId: CHAT },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    return { runId: run.id, taskId: task.id, dispatchId: dispatch.id }
  })
}

/** Whether the promise is still unresolved after `ms` of real time. */
async function stillPending(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const pending = Symbol('pending')
  const raced = await Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(pending), ms))
  ])
  return raced === pending
}

const PAST_QUIET = FORK_SETTLE_QUIET_MS + 800

it('returns settled only after both workers reported and the turn their reports started ended', async () => {
  const { db, wait, sendAndRun, endTurn, rig: current } = await start()
  await sendAndRun()
  const [first, second] = startWorkers(db, ['alpha', 'beta'])
  await endTurn()
  // Plain wait follows only the send's own turn: done while both workers still run.
  expect(await wait(500)).toMatchObject({ status: 'done', outcome: 'success' })

  const settled = wait(30_000, 'settled')
  expect(await stillPending(settled, PAST_QUIET)).toBe(true)

  db.workerReports.settleWorkerReport({ ...first, outcome: 'succeeded', result: 'alpha done' })
  expect(await stillPending(settled, PAST_QUIET)).toBe(true)
  db.workerReports.settleWorkerReport({ ...second, outcome: 'succeeded', result: 'beta done' })
  const mail = db.messages.insertMessage({
    from: `worker-beta`,
    to: ADDRESS,
    subject: 'beta done',
    type: 'worker_done',
    deliveryContract: 'current_delivery',
    runId: second.runId
  })
  // The report's mail waits to wake the chat.
  expect(await stillPending(settled, PAST_QUIET)).toBe(true)

  // The chat takes the mail into a follow-up turn.
  const followUp = await liveTurn(current, 'follow-up-turn')
  db.inbox.markAsRead([mail.id], { kind: 'session', sessionId: CHAT })
  expect(await stillPending(settled, PAST_QUIET)).toBe(true)
  await writeTurn(current, followUp, 'follow-up-turn', 'completed', 'success')

  expect(await settled).toMatchObject({ status: 'settled', orcaSessionId: CHAT })
})

it('names a worker that died without a report', async () => {
  const { db, wait, sendAndRun, endTurn } = await start()
  await sendAndRun()
  const [alive, dead] = startWorkers(db, ['alive', 'dead'])
  await endTurn()
  const settled = wait(30_000, 'settled')
  db.workerReports.settleWorkerReport({ ...alive, outcome: 'succeeded', result: 'done' })
  db.dispatchCompletion.failDispatch(dead.dispatchId, 'worker process exited', {
    workerProcessExited: true
  })

  expect(await settled).toMatchObject({
    status: 'worker_lost',
    workers: [{ taskId: dead.taskId, title: 'dead', dispatchId: dead.dispatchId }]
  })
})

it('holds on a worker on a paired server and names it when it dies there', async () => {
  const { db, wait, sendAndRun, endTurn } = await start()
  await sendAndRun()
  const run = db.runs.createRun({
    objective: 'paired',
    coordinatorHandle: ADDRESS,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: CHAT
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'remote', taskTitle: 'remote' })
  db.db
    .prepare(
      `INSERT INTO remote_placements (task_id, run_id, environment_id, conversation_id, state,
         request_key, prior_task_status) VALUES (?, ?, 'env_paired', 'conv_paired', 'reserved', 'k', 'ready')`
    )
    .run(task.id, run.id)
  await endTurn()

  const settled = wait(30_000, 'settled')
  expect(await stillPending(settled, PAST_QUIET)).toBe(true)
  // The server answered: its Dispatch runs the Task there.
  db.db
    .prepare(
      `UPDATE remote_placements SET state = 'accepted', dispatch_id = 'ctx_remote' WHERE task_id = ?`
    )
    .run(task.id)
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id,
         status) VALUES ('ctx_remote', 'conv_paired', ?, 'env_paired', ?, 'dispatched')`
    )
    .run(run.id, task.id)
  db.db.prepare(`UPDATE tasks SET status = 'dispatched' WHERE id = ?`).run(task.id)
  expect(await stillPending(settled, PAST_QUIET)).toBe(true)
  // The server's worker died without a report; the Task is back for a retry.
  db.db
    .prepare(
      `UPDATE remote_dispatches SET status = 'failed', last_failure = 'exited' WHERE dispatch_id = 'ctx_remote'`
    )
    .run()
  db.db.prepare(`UPDATE tasks SET status = 'ready' WHERE id = ?`).run(task.id)

  expect(await settled).toMatchObject({
    status: 'worker_lost',
    workers: [{ taskId: task.id, title: 'remote', dispatchId: 'ctx_remote', failure: 'exited' }]
  })
})

it('returns needs_answer with the open question id', async () => {
  const { wait, sendAndRun, endTurn, rig: current } = await start()
  await sendAndRun()
  await endTurn()
  const real = current.host.currentWork.bind(current.host)
  vi.spyOn(current.host, 'currentWork').mockImplementation(async (sessionId) => {
    const work = await real(sessionId)
    if (!work) {
      return work
    }
    return Object.assign(Object.create(Object.getPrototypeOf(work)), work, {
      actionablePrompts: () => [{ itemId: 'question-7', body: { kind: 'question' } }]
    })
  })

  expect(await wait(30_000, 'settled')).toMatchObject({
    status: 'needs_answer',
    question: { id: 'question-7', kind: 'question' }
  })
})

it('a timeout lists what still runs', async () => {
  const { db, wait, sendAndRun, endTurn } = await start()
  await sendAndRun()
  const [worker] = startWorkers(db, ['slow'])
  await endTurn()

  expect(await wait(1_200, 'settled')).toMatchObject({
    status: 'timed_out',
    stage: 'settling',
    holds: [
      {
        kind: 'worker_running',
        taskId: worker.taskId,
        title: 'slow',
        dispatchId: worker.dispatchId
      }
    ]
  })
})

it('plain wait is unchanged: done at the end of the send turn with workers still running', async () => {
  const { db, wait, sendAndRun, endTurn } = await start()
  await sendAndRun()
  startWorkers(db, ['still-running'])
  await endTurn()
  const plain = await wait(500)
  expect(plain).toMatchObject({ status: 'done', outcome: 'success' })
  expect(plain).not.toHaveProperty('holds')
})
