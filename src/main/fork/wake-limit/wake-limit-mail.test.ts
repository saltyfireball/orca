// BAD-2210: two chats that mail each other stop at the limit with their mail kept; worker reports,
// bot chats and coordinators with live workers go on; workers that mail each other stop at twice the
// limit and their coordinator is told (BAD-2326); a person's message lets the rest go. Through
// the real orchestration database, mail delivery, chat host and journal; the agents are scripted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { orchestrationMailNotice } from '../../../shared/agent-session/journal/agent-session-message-source'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { RigSendOptions } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import {
  MESSAGE_TYPES,
  type MessageType
} from '../../runtime/orchestration/db/orchestration-records'
import { OrchestrationStructuredMailboxPointerDelivery } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import type { StructuredMailboxPointerHost } from '../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import { forkWakeLimits, setForkWakeLimits, WakeLimits, type WakeLimitPorts } from './wake-limit'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createOrchestrationRpcHarness } from '../../runtime/rpc/methods/orchestration/rpc-test-harness'
import { liveDispatchesOf, tellCoordinatorOfHeldWorker } from './wake-limit-dispatches'
import { wakeLimitInbox } from './wake-limit-inbox'
import { coordinatesLiveWorkers, wakeLimitPorts } from './wake-limit-live'
import { countForkWakeHeldMail, forkWakeLimitMailOwner } from './wake-limit-mail'
import { emptyWakeLimitState } from './wake-limit-state'

const ADA = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const BO = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
const LEAD = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
const box = (sessionId: string) => `orca_session_id:${sessionId}`

let db: OrchestrationDb
let bots: Set<string>
/** Mail cards each chat was handed. */
let cards: Map<string, string[][]>
let delivery: OrchestrationStructuredMailboxPointerDelivery<never>

function limits(redriveMail: WakeLimitPorts['redriveMail']): WakeLimits {
  return new WakeLimits(emptyWakeLimitState(), {
    botOf: (sessionId) => (bots.has(sessionId) ? 'bot-1' : null),
    coordinatesLiveWorkers: (sessionId) => coordinatesLiveWorkers(db, sessionId),
    worksOnDispatch: (sessionId) => liveDispatchesOf(db, sessionId).length > 0,
    tellCoordinator: (worker) => tellCoordinatorOfHeldWorker(db, worker, () => undefined),
    title: (sessionId) => sessionId,
    redriveMail,
    startDelivery: async () => 'gone',
    save: async () => undefined,
    now: () => 1
  })
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  bots = new Set()
  cards = new Map([
    [ADA, []],
    [BO, []],
    [LEAD, []]
  ])
  const owner = forkWakeLimitMailOwner(
    {
      mailHeld: () => false,
      beforeSend: () => undefined,
      narrowBatch: (_id, messages) => ({ messages, ended: [] })
    },
    () => db
  )
  const sent = new Map<string, Parameters<StructuredMailboxPointerHost['send']>[0]['body']>()
  const host: StructuredMailboxPointerHost = {
    ...owner,
    send: async (input) => {
      if (!input.stillOwed()) {
        return { kind: 'obsolete' }
      }
      owner.beforeSend(input)
      sent.set(input.operationId, input.body)
      input.admitted?.()
      cards
        .get(input.sessionId)!
        .push(
          orchestrationMailNotice(input.body.from)!.messages.map((message) => message.messageId)
        )
      return { kind: 'sent', state: 'accepted' }
    },
    observe: async (_id, operationId) =>
      sent.has(operationId) ? { kind: 'accepted' } : { kind: 'absent' },
    observeMail: async (attempt) => ({
      epoch: 'epoch-1',
      state: sent.has(attempt.operation_id) ? { kind: 'accepted' } : { kind: 'absent' },
      body: sent.get(attempt.operation_id) ?? null,
      withdrawal: 'unknown'
    }),
    wakeQueue: () => undefined,
    withdraw: async () => ({ kind: 'absent' }),
    waitingCard: async () => false,
    idle: async () => true,
    currentFence: () => 1,
    watchJournal: () => () => undefined
  }
  delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) => {
      const owner = handle.startsWith('dispatch:')
        ? db.dispatches.getDispatchContextById(handle.slice(9))?.assignee_handle
        : handle.startsWith('run:')
          ? box(LEAD)
          : handle
      const sessionId = [ADA, BO, LEAD].find((id) => owner === box(id))
      return sessionId ? { sessionId, dispatchId: null } : null
    },
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host
  })
  setForkWakeLimits(
    limits((sessionId) => {
      delivery.deliverForHandle(box(sessionId))
      liveDispatchesOf(db, sessionId).forEach(({ id }) =>
        delivery.deliverForHandle(`dispatch:${id}`)
      )
    })
  )
})
afterEach(() => {
  setForkWakeLimits(null)
  db.close()
})

async function settle(): Promise<void> {
  for (let turn = 0; turn < 15; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** `dispatchId`: the sender's own Dispatch, as the send method records it for a worker. */
const mail = (from: string, to: string, type?: MessageType, dispatchId?: string) =>
  post(box(from), box(to), type, dispatchId)

async function post(
  from: string,
  to: string,
  type: MessageType = 'question',
  dispatchId?: string
): Promise<string> {
  const { id } = db.messages.insertMessage({
    from,
    to,
    subject: 'over to you',
    type,
    // A plain status waits a moment for more; an urgent one goes at once.
    ...(type === 'status' ? { priority: 'urgent' as const } : {}),
    senderDispatchId: dispatchId
  })
  delivery.deliverForHandle(to)
  await settle()
  return id
}

/** A worker of a Run that no chat here coordinates. */
function workerDispatch(): string {
  const run = db.runs.createRun({
    objective: 'work',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'work' })
  return db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
}

it('two chats that mail each other stop at the limit; reports still go, and the held mail goes on release', async () => {
  // Each answers the mail it is handed, for as long as it is handed any.
  let [reader, other] = [ADA, BO]
  await mail(BO, ADA)
  for (let turn = 0; turn < 80; turn += 1) {
    const had = cards.get(other)!.length
    await mail(reader, other)
    if (cards.get(other)!.length === had) {
      break
    }
    ;[reader, other] = [other, reader]
  }
  expect(cards.get(ADA)!.length).toBe(20)
  expect(cards.get(BO)!.length).toBe(20)
  const [stopped] = forkWakeLimits()!.list().chats
  expect(forkWakeLimits()!.list().chats).toHaveLength(1)
  other = stopped!.chatId === ADA ? BO : ADA
  const late = await mail(other, stopped!.chatId)
  expect(countForkWakeHeldMail(db, stopped!.chatId)).toBe(2)
  expect(db.inbox.getMessageById(late)?.read).toBe(0)

  const report = await mail(other, stopped!.chatId, 'worker_done', workerDispatch())
  expect(cards.get(stopped!.chatId)!.at(-1)).toEqual([report])
  forkWakeLimits()!.release(stopped!.chatId)
  await settle()
  expect(cards.get(stopped!.chatId)!.at(-1)).toHaveLength(2)
  expect(cards.get(stopped!.chatId)!.at(-1)).toContain(late)
  expect(db.inbox.getMessageById(late)?.read).toBe(1)
})

// A heartbeat is stored as read and wakes no chat.
const WAKING = MESSAGE_TYPES.filter((type) => type !== 'heartbeat')
const REPORTS: readonly MessageType[] = ['worker_done', 'escalation', 'merge_ready', 'dispatch']

it.each(WAKING)('two chats that send each other %s mail are held at the limit', async (type) => {
  for (let n = 0; n < 25; n += 1) {
    await mail(BO, ADA, type)
    await mail(ADA, BO, type)
  }
  expect([cards.get(ADA)!.length, cards.get(BO)!.length]).toEqual([20, 20])
  expect(
    forkWakeLimits()!
      .list()
      .chats.map(({ chatId }) => chatId)
      .toSorted()
  ).toEqual([ADA, BO])
  expect(countForkWakeHeldMail(db, ADA)).toBe(5)
})

it.each(REPORTS)("a real worker's %s mail is never counted or held", async (type) => {
  const dispatchId = workerDispatch()
  for (let n = 0; n < 25; n += 1) {
    await mail(BO, ADA, type, dispatchId)
  }
  expect(cards.get(ADA)).toHaveLength(25)
  expect(forkWakeLimits()!.list().chats).toEqual([])
})

it('a heartbeat wakes no chat', async () => {
  await mail(BO, ADA, 'heartbeat')
  expect(cards.get(ADA)).toEqual([])
})

/** A Run LEAD coordinates, with ADA and BO as its workers; their Dispatch mailboxes. */
function crew(creatorOfBo: 'lead' | 'ada' = 'lead') {
  const run = db.runs.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: LEAD
  })
  const start = (chat: typeof ADA, by: typeof LEAD) => {
    const task = db.tasks.createTask({ runId: run.id, spec: `work of ${chat}` })
    return db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: box(chat),
      creator: { kind: 'session', orcaSessionId: by },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
  }
  const ada = start(ADA, LEAD)
  const bo = start(BO, creatorOfBo === 'ada' ? ADA : LEAD)
  return { run: `run:${run.id}`, ada, bo, toAda: `dispatch:${ada}`, toBo: `dispatch:${bo}` }
}

it('two workers that answer each other stop at twice the limit; their coordinator is told and still reaches them', async () => {
  const { run, ada, toAda, toBo } = crew()
  await forkWakeLimits()!.setLimit('default', 1)
  for (let n = 0; n < 2; n += 1) {
    await post(box(BO), toAda)
    await post(box(ADA), toBo)
  }
  expect([cards.get(ADA)!.length, cards.get(BO)!.length]).toEqual([2, 2])
  expect(cards.get(LEAD)).toEqual([])

  // Also when the worker calls it an escalation: it does not report to that worker.
  const third = await post(box(BO), toAda, 'escalation')
  const fourth = await post(box(BO), toAda)
  expect(cards.get(ADA)).toHaveLength(2)
  expect(countForkWakeHeldMail(db, ADA)).toBe(2)
  const [row, ...others] = await wakeLimitInbox((id) => countForkWakeHeldMail(db, id)).items()
  expect(others).toEqual([])
  expect(row?.question).toContain('2 messages from other agents so far')

  const told = db.inbox.getUnreadMessages(run)
  expect(told).toHaveLength(1)
  expect(told[0]).toMatchObject({ type: 'escalation', from_handle: toAda })
  expect(told[0]!.body).toContain(`"work of ${ADA}"`)
  expect(told[0]!.body).toContain('2 times in a row by mail from other agents')

  const instruction = await post(box(LEAD), toAda)
  expect(cards.get(ADA)!.at(-1)).toEqual([instruction])
  const report = await post(box(ADA), run, 'worker_done', ada)
  expect(cards.get(LEAD)!.flat()).toContain(report)

  forkWakeLimits()!.release(ADA)
  await settle()
  expect(cards.get(ADA)!.slice(3).flat().toSorted()).toEqual([third, fourth].toSorted())
  expect(countForkWakeHeldMail(db, ADA)).toBe(0)
})

it("a coordinator's mail and a helper's mail to the worker that started it are never held", async () => {
  const { bo, toAda, toBo } = crew('ada')
  await forkWakeLimits()!.setLimit(`chat:${ADA}`, 2)
  await forkWakeLimits()!.setLimit(`chat:${BO}`, 2)
  for (let n = 0; n < 5; n += 1) {
    await post(box(LEAD), toAda)
    await post(box(ADA), toBo)
    await post(box(BO), toAda, 'question')
    await post(box(BO), toAda, 'escalation', bo)
  }
  expect([cards.get(ADA)!.length, cards.get(BO)!.length]).toEqual([15, 5])
  expect(forkWakeLimits()!.list().chats).toEqual([])
})

it('a bot chat and a coordinator with a live worker have no limit until the owner sets one', async () => {
  bots.add(ADA)
  const run = db.runs.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: BO
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'work' })
  const dispatch = db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  for (let n = 0; n < 25; n += 1) {
    await mail(BO, ADA)
    await mail(ADA, BO)
  }
  expect([cards.get(ADA)!.length, cards.get(BO)!.length]).toEqual([25, 25])

  await forkWakeLimits()!.setLimit('bot:bot-1', 2)
  await forkWakeLimits()!.setLimit(`chat:${BO}`, 3)
  for (let n = 0; n < 5; n += 1) {
    await mail(BO, ADA)
    await mail(ADA, BO)
  }
  expect([cards.get(ADA)!.length, cards.get(BO)!.length]).toEqual([27, 28])

  // With its workers done the coordinator is a chat like any other.
  await forkWakeLimits()!.setLimit(`chat:${BO}`, null)
  db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
  expect(coordinatesLiveWorkers(db, BO)).toBe(false)
})

it.each<[string, RigSendOptions, boolean]>([
  ['a person at this computer', { typedBy: { by: 'host' } }, true],
  ['an agent through the CLI', { typedBy: { by: 'agent' } }, false],
  ['Orca itself', { internal: true }, false]
])(
  'a message from %s releases what the chat holds only if a person sent it',
  async (_who, options, releases) => {
    const rig = await createQueuedMessageTestRig({ agent: 'claude' })
    try {
      const redrive = vi.fn()
      const own = limits(redrive)
      setForkWakeLimits(own)
      await own.setLimit('default', 1)
      own.note(HOST_TEST_SESSION)
      own.hold(HOST_TEST_SESSION)
      await rig.workingSend(options)
      expect(own.atLimit(HOST_TEST_SESSION)).toBe(!releases)
      expect(redrive.mock.calls).toEqual(releases ? [[HOST_TEST_SESSION]] : [])
    } finally {
      await rig.dispose()
    }
  }
)

it('holds mail in the running app until a person writes in the chat', async () => {
  const harness = createOrchestrationRpcHarness()
  const rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  try {
    const app = harness.setup()
    setStructuredAgentSessionHost(rig.host)
    const own = new WakeLimits(emptyWakeLimitState(), {
      ...wakeLimitPorts(app.runtime, async () => undefined),
      title: (sessionId) => sessionId
    })
    setForkWakeLimits(own)
    await own.setLimit('default', 1)
    own.note(HOST_TEST_SESSION)
    const { id } = app.db.messages.insertMessage({
      from: box(BO),
      to: box(HOST_TEST_SESSION),
      subject: 'over to you',
      type: 'question'
    })
    app.runtime.parts.mail.notifyMessageArrived(box(HOST_TEST_SESSION), 'question')
    await vi.waitFor(() => expect(own.list().chats).toHaveLength(1))
    expect(app.db.inbox.getMessageById(id)?.delivered_at).toBeNull()
    await rig.send('go on', undefined, { typedBy: { by: 'host' } }).result
    // Released, and the mail that then went is the first wake of the new count.
    await vi.waitFor(() => {
      const { sessions } = rig.host.collaboratorsForTests()
      if (sessions.get(HOST_TEST_SESSION)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect(own.list().chats).toEqual([])
      expect(own.state.chats.get(HOST_TEST_SESSION)?.count).toBe(1)
    })
  } finally {
    setStructuredAgentSessionHost(null)
    harness.cleanup()
    await rig.dispose()
  }
})

it('holds what a worker is sent by another in the running app, and lets its coordinator through', async () => {
  const harness = createOrchestrationRpcHarness()
  const rig = await createQueuedMessageTestRig({ agent: 'claude' })
  try {
    const app = harness.setup()
    setStructuredAgentSessionHost(rig.host)
    const own = new WakeLimits(
      emptyWakeLimitState(),
      wakeLimitPorts(app.runtime, async () => undefined)
    )
    setForkWakeLimits(own)
    await own.setLimit('default', 1)
    const start = (spec: string, assigneeHandle: string) =>
      app.db.dispatches.createDispatchContext({
        taskId: app.db.tasks.createTask({ spec }).id,
        assigneeHandle,
        creator: { kind: 'terminal', handle: 'term_coord' },
        maxDepth: Number.MAX_SAFE_INTEGER
      }).id
    const worker = start('build the parser', box(HOST_TEST_SESSION))
    start('review the parser', 'term_peer')
    own.note(HOST_TEST_SESSION)
    own.note(HOST_TEST_SESSION)
    const send = (from: string, subject: string) =>
      harness.call(
        'orchestration.send',
        { from, to: `dispatch:${worker}`, subject, body: 'x', type: 'question' },
        app.ctx
      )
    const mailbox = () => app.db.inbox.getUndeliveredUnreadMessages(`dispatch:${worker}`)
    await send('term_peer', 'from the other worker')
    await vi.waitFor(() => expect(own.list().chats).toMatchObject([{ count: 2, held: true }]))
    await send('term_coord', 'from the coordinator')
    await vi.waitFor(() =>
      expect(mailbox().map(({ subject }) => subject)).toEqual(['from the other worker'])
    )
    const told = app.db.inbox.getUnreadMessages(`run:${app.activeRunId}`)
    expect(told.map(({ type, body }) => [type, body.includes('"build the parser"')])).toEqual([
      ['escalation', true]
    ])
  } finally {
    setStructuredAgentSessionHost(null)
    harness.cleanup()
    await rig.dispose()
  }
})
