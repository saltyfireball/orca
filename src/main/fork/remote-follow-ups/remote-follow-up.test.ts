// A send to a finished worker a paired server owns reopens it there under a new Dispatch. Through the
// real route, import, queue triggers and readers: that Dispatch reads as the worker (working, then
// finished), stays on the item that linked the first one, and a reply to its mail goes to the server.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../runtime/rpc/core'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import type { OrchestrationWorkerServer } from '../../runtime/orchestration/federation/environment-transport'
import { routeRemoteOwnedCall } from '../../runtime/orchestration/federation/remote-owned/remote-owned-route'
import { importRemoteOwnedItem } from '../../runtime/orchestration/db/remote-owned/remote-owned-import'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../../runtime/orchestration/db/remote-owned/remote-placements'
import {
  openRemoteRunLink,
  remoteServerPin,
  type RemoteRunLinkRow
} from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import { readWorkers } from '../../bots/work/bot-work-workers-read'
import type { BotWorkRuntime } from '../../bots/work/bot-work-runtime'
import {
  lineageAncestors,
  linksOutsideLinkedChains
} from '../../bots/items/bot-item-dispatch-facts'
import { resetForkTablesForTests } from '../fork-tables/fork-tables-client'
import { withFlatParts } from '../flat-runtime.test-fixture'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_studio',
  name: 'studio',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const TASK = 'task_0123456789ab'
const FOLLOW_TASK = 'task_followup0001'

let home: OrchestrationDb
let server: OrchestrationDb
let link: RemoteRunLinkRow
let peerRunId: string
let first: string
let serverCalls: { method: string; params: Record<string, unknown> }[]
let serverAnswer: unknown

beforeEach(() => {
  resetForkTablesForTests()
  home = new OrchestrationDb(':memory:')
  server = new OrchestrationDb(':memory:')
  const runId = home.runs.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  link = openRemoteRunLink(home, runId, SERVER)
  reserveRemotePlacement(home, {
    link,
    taskId: TASK,
    requestKey: 'k',
    create: { spec: 'write the parser', taskTitle: 'Write the parser' },
    creator: { kind: 'system' }
  })
  peerRunId = server.peerRuns.admitPeerRun({
    peerFingerprint: 'fp_home',
    peerRun: { runId, conversationId: link.conversation_id, label: 'home' }
  }).run_id
  server.tasks.createTask({ id: TASK, spec: 'write the parser', runId: peerRunId })
  first = createRootDispatch(server, TASK, 'term_worker').id
  recordRemoteStart(home, {
    conversationId: link.conversation_id,
    taskId: TASK,
    dispatchId: first,
    requestKey: 'k',
    peerRunId
  })
  serverCalls = []
  serverAnswer = {}
})
afterEach(() => {
  home.close()
  server.close()
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route, import and readers use only these members.
const runtime = (): OrcaRuntimeService =>
  withFlatParts({
    getOrchestrationDb: () => home,
    resolveOrchestrationWorkerServer: async () => SERVER,
    getRuntimeId: () => 'runtime_home',
    readMachineName: () => 'home',
    notifyMessageArrived: () => {},
    callOrchestrationWorkerServer: async (_env: string, method: string, params: never) => {
      serverCalls.push({ method, params })
      return serverAnswer
    }
  }) as unknown as OrcaRuntimeService

async function route(method: string, params: Record<string, unknown>) {
  const rt = runtime()
  const found = eraseRpcMethods(ORCHESTRATION_METHODS).find((m) => m.name === method)
  if (!found || isStreamingMethod(found)) {
    throw new Error(`${method} is a plain method`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local CLI caller.
  const ctx = { runtime: rt } as unknown as RpcContext
  return routeRemoteOwnedCall(
    rt,
    found,
    { id: 'r1', authToken: '', method, params },
    found.params ? found.params.parse(params) : params,
    ctx
  )
}

/** Imports everything the server queued home since the last pull, as the pull loop does. */
function pullHome(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these columns.
  const items = server.db
    .prepare(
      `SELECT sequence, message_id AS messageId, kind, payload FROM federation_relay_items
       WHERE dispatch_id = ? AND direction = 'to_home' ORDER BY sequence`
    )
    .all(link.conversation_id) as {
    sequence: number
    messageId: string
    kind: string
    payload: string
  }[]
  for (const item of items) {
    importRemoteOwnedItem(home, remoteServerPin(SERVER), {
      ...item,
      conversationId: link.conversation_id
    })
  }
}

function setServerStatus(dispatchId: string, status: string): void {
  server.db.prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?').run(status, dispatchId)
}

/** The server reopens the finished worker: a new Task and Dispatch continuing the first. */
function reopenOnServer(): string {
  setServerStatus(first, 'completed')
  server.tasks.createTask({ id: FOLLOW_TASK, spec: 'add tests', runId: peerRunId })
  const next = createRootDispatch(server, FOLLOW_TASK, 'term_worker').id
  server.db
    .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
    .run(first, next)
  // Its next state change carries the Dispatch it continues home, as a real start's does.
  setServerStatus(next, 'pending')
  return next
}

const botWork = (): BotWorkRuntime => runtime() as unknown as BotWorkRuntime

it('reads a reopened server worker as its new Dispatch, working then finished, on the same item', async () => {
  pullHome()
  const next = reopenOnServer()
  serverAnswer = { dispatchId: next, taskId: FOLLOW_TASK, delivery: 'reopened', followUpOf: first }
  await route('orchestration.send', {
    from: 'term_coord',
    to: `dispatch:${first}`,
    subject: 'Add tests',
    body: 'cover the parser',
    type: 'dispatch'
  })
  expect(serverCalls.map((call) => call.method)).toEqual(['orchestration.send'])

  // The work list's row and the item's link both name the first Dispatch.
  const working = (await readWorkers(botWork(), [first])).get(first)
  expect(working).toMatchObject({
    dispatchId: next,
    taskId: FOLLOW_TASK,
    title: 'Add tests',
    state: 'working',
    serverOwned: true
  })
  // A link to the new Dispatch itself reads it too, never as missing.
  expect((await readWorkers(botWork(), [next])).get(next)).toMatchObject({ state: 'working' })

  setServerStatus(next, 'dispatched')
  setServerStatus(next, 'completed')
  pullHome()
  expect((await readWorkers(botWork(), [first])).get(first)).toMatchObject({
    dispatchId: next,
    state: 'completed'
  })

  // The item that linked the first Dispatch already holds this worker.
  expect(lineageAncestors(home, next)).toEqual([next, first])
  expect(
    linksOutsideLinkedChains(
      home,
      [{ kind: 'dispatch', ref: first }],
      [{ kind: 'dispatch', ref: next }]
    )
  ).toEqual([])
})

it('learns a follow-up from the server queue alone, titled after the earlier Task', async () => {
  pullHome()
  const next = reopenOnServer()
  setServerStatus(next, 'dispatched')
  pullHome()
  expect((await readWorkers(botWork(), [first])).get(first)).toMatchObject({
    dispatchId: next,
    title: 'Write the parser',
    state: 'working'
  })
})

it('sends a reply to mail from the reopened worker to its server', async () => {
  pullHome()
  const next = reopenOnServer()
  setServerStatus(next, 'dispatched')
  const sent = server.messages.insertMessage({
    from: 'term_worker',
    to: `run:${peerRunId}`,
    subject: 'Which parser?',
    body: 'the old or the new one',
    type: 'escalation',
    runId: peerRunId,
    senderDispatchId: next
  })
  pullHome()
  expect(home.inbox.getMessageById(sent.id)).toBeDefined()

  serverAnswer = { message: { id: 'msg_reply' } }
  const routed = await route('orchestration.reply', {
    from: 'term_coord',
    id: sent.id,
    body: 'the new one'
  })
  expect(routed.handled).toBe(true)
  expect(serverCalls).toEqual([
    {
      method: 'orchestration.reply',
      params: expect.objectContaining({ id: sent.id, body: 'the new one' })
    }
  ])
})
