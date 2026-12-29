// BAD-2206: a lively group must not start an agent for every message. Heard messages go the way the
// Telegram and Lark hosts send them, through the real automation service, run history, caps file and
// Decision inbox source; only the bot's chat is scripted.
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationEventTrigger
} from '../../../shared/automation-event-triggers'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import { startHeardMessageRuns } from '../../local-connectors/message-triggers'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import {
  loadAgentGuardScopeState,
  setAgentGuardAutomationCap
} from '../agent-guards/agent-guards-scopes'
import { automationCapsFile } from '../agent-guards/automation-caps-state'
import { inboxSourceItems, pauseFromInboxSource } from '../idle-recovery/idle-recovery-sources'
import { forgetMessageRunStartsForTests } from './message-run-limit'
import { installMessageLimitInbox } from './message-run-limit-inbox'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const START = Date.UTC(2026, 10, 25, 12, 0, 0)
const HOUR = 60 * 60_000
const ADA = '7001'
const LIN = '7002'
let clock = START

beforeEach(async () => {
  clock = START
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-message-limit-'))
  forgetMessageRunStartsForTests()
  await loadAgentGuardScopeState(automationCapsFile(testState.dir, () => {}))
})
afterEach(async () => {
  vi.useRealTimers()
  await closeTestStores()
  removeTreeSync(testState.dir)
})

function setUp(...from: (string[] | undefined)[]) {
  const store = createStore()
  const bot = seedBot(store)
  const on = from.map((people, index): AutomationEventTrigger => ({
    id: `rule-${index}`,
    source: 'telegram',
    event: 'message',
    ...(people ? { from: people } : {})
  }))
  const automation = seedBotAutomation(store, bot, {}, { ...EVENT_ONLY_SCHEDULE, on })
  const sessions = fakeSessions()
  sessions.startConversation.mockImplementation(async () => ({
    sessionId: randomUUID(),
    clientMessageId: 'message',
    fingerprint: 'fingerprint'
  }))
  const service = new AutomationService(store, {
    tickMs: 60_000,
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  installMessageLimitInbox(() => store, testState.dir)
  let message = 0
  /** A new group message, `after` ms on from the one before. */
  const say = async (author: string, after = 4_000): Promise<void> => {
    clock += after
    vi.setSystemTime(clock)
    message += 1
    const ref = `telegram:1:-5:${message}`
    await startHeardMessageRuns(
      {
        automations: () => store.listAutomations(),
        run: (id, event, gate) => service.runForEvent(id, event, gate)
      },
      bot,
      {
        source: 'telegram',
        placeRefs: ['telegram:1:-5'],
        authorId: author,
        authorRef: author,
        key: `-5:${message}`,
        threadRef: ref,
        messageRef: ref,
        externalId: ref,
        occurredAt: clock,
        text: `Message ${message}`
      },
      {
        ownerIsInGroup: async () => true,
        names: async () => ({}),
        threadHasChat: () => false,
        openThread: () => {}
      }
    )
  }
  const runs = () => store.listAutomationRuns(automation.id)
  const skipped = () => runs().filter((run) => run.status === 'skipped_unavailable')
  return { automation, sessions, say, runs, skipped }
}

const rows = async () => (await inboxSourceItems()).filter((row) => row.source === 'message-limit')

it('starts at most ten runs for fifteen messages in a minute, with the rest in one skipped run and one inbox row', async () => {
  const { automation, sessions, say, skipped } = setUp(undefined)
  for (let count = 0; count < 15; count += 1) {
    await say(LIN)
  }
  expect(sessions.startConversation).toHaveBeenCalledTimes(10)
  expect(skipped()).toMatchObject([{ occurrenceCount: 5, event: { text: 'Message 15' } }])
  expect(skipped()[0]?.eventKeys).toEqual(['-5:11', '-5:12', '-5:13', '-5:14'])
  expect(await rows()).toMatchObject([
    { chatId: `message-limit:${automation.id}`, question: expect.stringContaining('5 messages') }
  ])

  // A restart forgets nothing, and a dismissed row does not come back for the next message.
  forgetMessageRunStartsForTests()
  const chatId = `message-limit:${automation.id}`
  await pauseFromInboxSource({ chatId, paused: true, source: 'message-limit' }, 0)
  await say(LIN)
  expect(sessions.startConversation).toHaveBeenCalledTimes(10)
  expect(await rows()).toEqual([])

  await say(LIN, HOUR)
  expect(sessions.startConversation).toHaveBeenCalledTimes(11)
})

it('keeps the limit when a busy group sends more messages than run history keeps', async () => {
  const { sessions, say, runs } = setUp(undefined)
  for (let count = 0; count < 130; count += 1) {
    await say(LIN, 1_000)
  }
  expect(sessions.startConversation).toHaveBeenCalledTimes(10)
  expect(runs()).toHaveLength(11)
})

it('leaves a rule that names its sender out of the limit, whatever others in the group write', async () => {
  const { sessions, say, skipped } = setUp(undefined, [ADA])
  for (let count = 0; count < 12; count += 1) {
    await say(LIN)
  }
  expect(sessions.startConversation).toHaveBeenCalledTimes(10)
  for (let count = 0; count < 12; count += 1) {
    await say(ADA)
  }
  expect(sessions.startConversation).toHaveBeenCalledTimes(22)
  expect(skipped()).toMatchObject([{ occurrenceCount: 2 }])
})

it("takes the automation's own limit, kept over a restart, and none for 0", async () => {
  const { automation, sessions, say } = setUp(undefined)
  await setAgentGuardAutomationCap(automation.id, { messagesPerHour: 2 })
  await loadAgentGuardScopeState(automationCapsFile(testState.dir, () => {}))
  for (let count = 0; count < 5; count += 1) {
    await say(LIN)
  }
  expect(sessions.startConversation).toHaveBeenCalledTimes(2)
  await setAgentGuardAutomationCap(automation.id, { messagesPerHour: 0 })
  for (let count = 0; count < 12; count += 1) {
    await say(LIN)
  }
  expect(sessions.startConversation).toHaveBeenCalledTimes(14)
})
