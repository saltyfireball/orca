// BAD-1332 through the real wiring: the chat host's turn-completion feed emits a failed turn, the
// agent event source matches it against an agent.error automation in a real store, and a turn a
// usage limit or a sign-in failure ended starts nothing, so a limit grows no chain of bot runs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { seedBot, seedBotAutomation } from '../../automations/bot-automation.test-fixture'
import { StructuredAgentSessionTurnCompletionFeed } from '../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import type { StructuredAgentSessionStatusState } from '../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import { parseAutomationEventTrigger } from '../../../cli/automations/automation-event-trigger-spec'
import { AgentEventSource, type AgentEventChatHost } from './agent-event-source'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const location = { kind: 'local' } as const

function state(turnId: string, failure?: string): StructuredAgentSessionStatusState {
  const running = failure === undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return {
    latestRequest: {
      kind: 'turn',
      id: turnId,
      turnState: running ? 'running' : 'completed',
      outcome: running ? null : 'failure',
      settledAt: running ? undefined : 1
    },
    owesWork: false,
    pendingPromptIds: [],
    summary: { status: running ? 'working' : 'idle' },
    ...(failure
      ? { turnFailure: { kind: failure, detail: { text: `${failure} here`, audience: 'person' } } }
      : {})
  } as unknown as StructuredAgentSessionStatusState
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-agent-event-limit-test-'))
})
afterEach(async () => {
  await closeTestStores()
  removeTreeSync(testState.dir)
})

it('starts nothing on an error a usage limit or a sign-in caused, and does on any other', async () => {
  const store = await createStore()
  const bot = seedBot(store, { name: 'Lantern' })
  const automation = seedBotAutomation(
    store,
    bot,
    {},
    {
      name: 'On errors',
      ...EVENT_ONLY_SCHEDULE,
      on: [parseAutomationEventTrigger('agent.error kind=chat bot=*')]
    }
  )
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat-1', { params: { location } }]]) as never,
    now: () => Date.now(),
    readStatusState: async () => null,
    readChildWork: () => [],
    reobserve: () => {}
  })
  const host: AgentEventChatHost = {
    subscribeTurnCompletions: (subscriber) => feed.subscribe(subscriber),
    reads: { approvalPrompt: async () => null as never },
    readStatusSummary: () => ({ lastAssistantMessage: 'Working on it.' }) as never,
    deps: {
      store: {
        getConversation: (sessionId: string) =>
          ({
            sessionId,
            conversationName: 'Fix the parser',
            location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
          }) as never
      }
    }
  }
  const started: string[] = []
  const source = new AgentEventSource({
    automations: () => store.listAutomations(),
    runsOf: (id) => store.listAutomationRuns(id),
    bots: () => store.getBots(),
    runForEvent: async (id, event) => {
      started.push(`${id}:${event.text}`)
      return null
    },
    maxDepth: () => 3,
    now: () => Date.now()
  })
  feed.subscribe({ id: 'agent-events', emit: (event) => void source.chatEvent(host, event) })
  let sequence = 0
  const observe = (value: StructuredAgentSessionStatusState) =>
    feed.observeProjection('chat-1', { epoch: 'e', sequence: ++sequence, state: value })

  observe(state('t0', 'providerError'))
  for (const [turn, failure] of [
    ['t1', 'usageLimitReached'],
    ['t2', 'notSignedIn'],
    ['t3', 'providerError']
  ] as const) {
    observe(state(turn))
    observe(state(turn, failure))
  }
  // The plain error is the last turn; by the time it starts, the two before it would have.
  await vi.waitFor(() => expect(started.some((line) => line.includes('providerError'))).toBe(true))
  expect(started).toHaveLength(1)
  expect(started[0]).toMatch(new RegExp(`^${automation.id}:`))
})
