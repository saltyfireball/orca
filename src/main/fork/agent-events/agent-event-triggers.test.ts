// agent.* triggers through the real wiring: the chat host's turn-completion feed emits, the source
// matches against automations in a real store, and AutomationService starts the runs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import { automationRunPrompt } from '../../automations/automation-event-prompt'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import { StructuredAgentSessionTurnCompletionFeed } from '../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import type { StructuredAgentSessionStatusState } from '../../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import { parseAutomationEventTrigger } from '../../../cli/automations/automation-event-trigger-spec'
import { formatAgentTrigger } from '../../../cli/automations/automation-agent-trigger-spec'
import type { AutomationAgentTrigger } from '../../../shared/automation-agent-triggers'
import { AgentEventSource, type AgentEventChatHost } from './agent-event-source'
import { AgentEventRateLimit } from './agent-event-starts'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const location = { kind: 'local' } as const

function state(
  turnId: string,
  phase: 'running' | 'success' | 'failure',
  prompts: string[] = []
): StructuredAgentSessionStatusState {
  const running = phase === 'running'
  const value = {
    latestRequest: {
      kind: 'turn',
      id: turnId,
      turnState: running ? 'running' : 'completed',
      outcome: running ? null : phase,
      settledAt: running ? undefined : 1
    },
    owesWork: false,
    pendingPromptIds: prompts,
    summary: { status: prompts.length ? 'attention' : running ? 'working' : 'idle' },
    ...(phase === 'failure'
      ? {
          turnFailure: { kind: 'providerError', detail: { text: 'quota hit', audience: 'person' } }
        }
      : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return value as unknown as StructuredAgentSessionStatusState
}

describe('agent.* automation triggers', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-agent-event-test-'))
  })
  afterEach(async () => {
    await closeTestStores()
    removeTreeSync(testState.dir)
  })

  async function setup(perMinute = 6) {
    const store = await createStore()
    const bot = seedBot(store, { name: 'Tessera' })
    const service = new AutomationService(store, {
      tickMs: 60_000,
      botDispatcher: createBotAutomationDispatcher(fakeSessions(), fakeResults().results)
    })
    const feed = new StructuredAgentSessionTurnCompletionFeed({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
      sessions: new Map([
        ['chat-1', { params: { location } }],
        ['chat-2', { params: { location } }]
      ]) as never,
      now: () => Date.now(),
      readStatusState: async () => null,
      readChildWork: () => []
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const host: AgentEventChatHost = {
      subscribeTurnCompletions: (subscriber) => feed.subscribe(subscriber),
      approvalPrompt: async () =>
        ({
          revision: 1,
          body: {
            kind: 'question',
            question: 'Ship it to staging or prod?',
            options: [],
            resolution: { state: 'pending' }
          }
        }) as never,
      readStatusSummary: () => ({ lastAssistantMessage: 'All tests pass.' }) as never,
      deps: {
        store: {
          getConversation: (sessionId: string) =>
            ({
              sessionId,
              conversationName: `Fix the parser ${sessionId}`,
              location: { workspaceId: sessionId === 'chat-1' ? 'ws-alpha' : home }
            }) as never
        }
      }
    }
    const logs: string[] = []
    const source = new AgentEventSource({
      automations: () => store.listAutomations(),
      runsOf: (id) => store.listAutomationRuns(id),
      bots: () => store.getBots(),
      runForEvent: (id, event) => service.runForEvent(id, event),
      now: () => Date.now(),
      limit: new AgentEventRateLimit(perMinute, (line) => logs.push(line))
    })
    feed.subscribe({
      id: 'fork-agent-event-triggers',
      includePrompts: true,
      emit: (event) => void source.chatEvent(host, event)
    })
    const sequences = new Map<string, number>()
    const observe = (sessionId: string, value: StructuredAgentSessionStatusState) => {
      const sequence = (sequences.get(sessionId) ?? 0) + 1
      sequences.set(sessionId, sequence)
      feed.observeProjection(sessionId, { epoch: 'e', sequence, state: value })
    }
    const make = (spec: string, extra: object = {}) =>
      seedBotAutomation(
        store,
        bot,
        {},
        {
          name: spec,
          ...EVENT_ONLY_SCHEDULE,
          on: [parseAutomationEventTrigger(spec)],
          ...extra
        }
      )
    return { store, service, source, host, observe, make, logs, bot }
  }

  const finish = (
    observe: (id: string, s: StructuredAgentSessionStatusState) => void,
    id: string,
    turn: string
  ) => {
    observe(id, state(turn, 'running'))
    observe(id, state(turn, 'success'))
  }

  it('fires once per finish, two close finishes each, and never again on a replay', async () => {
    const { store, service, host, observe, make } = await setup()
    const auto = make('agent.finished workspace=ws-alpha')
    observe('chat-1', state('t0', 'success'))
    finish(observe, 'chat-1', 't1')
    finish(observe, 'chat-1', 't2')
    await vi.waitFor(() => expect(store.listAutomationRuns(auto.id)).toHaveLength(2))
    const [run] = store.listAutomationRuns(auto.id)
    expect(run?.event).toMatchObject({ source: 'agent', event: 'finished' })
    expect(run?.event?.text).toContain('orca_session_id:chat-1')
    expect(run?.event?.text).toContain('All tests pass.')

    // A restarted source, with nothing in memory, given the same completion again starts nothing.
    const restarted = new AgentEventSource({
      automations: () => store.listAutomations(),
      runsOf: (id) => store.listAutomationRuns(id),
      bots: () => store.getBots(),
      runForEvent: (id, event) => service.runForEvent(id, event),
      now: () => Date.now()
    })
    await restarted.chatEvent(host, {
      type: 'completion',
      completion: {
        scope: location as never,
        sessionId: 'chat-1',
        turnId: 't2',
        outcome: 'success',
        completedAt: Date.now()
      }
    })
    expect(store.listAutomationRuns(auto.id)).toHaveLength(2)
  })

  it('a question carries its text, quoted as data; an error names its failure; a Stop is nothing', async () => {
    const { store, observe, make } = await setup()
    const asked = make('agent.question')
    const failed = make('agent.error kind=chat')
    observe('chat-1', state('t0', 'success'))
    observe('chat-1', state('t1', 'running'))
    observe('chat-1', state('t1', 'running', ['p1']))
    observe('chat-1', state('t1', 'failure'))
    await vi.waitFor(() => {
      expect(store.listAutomationRuns(asked.id)).toHaveLength(1)
      expect(store.listAutomationRuns(failed.id)).toHaveLength(1)
    })
    const prompt = automationRunPrompt('Answer it', store.listAutomationRuns(asked.id)[0]?.event)
    const [outside, fenced] = prompt.split('\n<<<\n')
    expect(outside).not.toContain('Ship it to staging or prod?')
    expect(fenced).toContain('Question:\nShip it to staging or prod?')
    expect(store.listAutomationRuns(failed.id)[0]?.event?.text).toContain('Error:\nquota hit')
  })

  it("filters by bot and contains, and skips the automation's own run chat", async () => {
    const { store, service, observe, make } = await setup()
    const byBot = make('agent.finished bot=tessera')
    const byText = make('agent.finished contains="parser chat-1"')
    observe('chat-1', state('t0', 'success'))
    observe('chat-2', state('t0', 'success'))
    finish(observe, 'chat-1', 't1')
    finish(observe, 'chat-2', 't1')
    await vi.waitFor(() => {
      expect(store.listAutomationRuns(byBot.id)).toHaveLength(1)
      expect(store.listAutomationRuns(byText.id)).toHaveLength(1)
    })
    expect(store.listAutomationRuns(byBot.id)[0]?.event?.text).toContain('Bot: Tessera')

    // byBot's run is chat-2 now: chat-2's next finish is its own turn and must not wake it.
    const [own] = store.listAutomationRuns(byBot.id)
    await service.markDispatchResult({
      runId: own!.id,
      status: 'dispatched',
      sessionKind: 'chat',
      chatSessionId: 'chat-2'
    })
    finish(observe, 'chat-2', 't2')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(store.listAutomationRuns(byBot.id)).toHaveLength(1)
  })

  it('caps runs per automation a minute and counts the drops', async () => {
    const { store, observe, make, logs } = await setup(2)
    const auto = make('agent.finished')
    observe('chat-1', state('t0', 'success'))
    for (const turn of ['a', 'b', 'c', 'd']) {
      finish(observe, 'chat-1', turn)
    }
    await vi.waitFor(() => expect(store.listAutomationRuns(auto.id)).toHaveLength(2))
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('over 2 runs a minute')
  })

  it('a --once wait takes its first agent event only', async () => {
    const { store, observe, make } = await setup()
    const wait = make('agent.finished', { once: {} })
    observe('chat-1', state('t0', 'success'))
    finish(observe, 'chat-1', 't1')
    finish(observe, 'chat-1', 't2')
    await vi.waitFor(() => expect(store.listAutomationRuns(wait.id)).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(store.listAutomationRuns(wait.id)).toHaveLength(1)
  })

  it('an --on value parses back to the same rule', () => {
    const rule = parseAutomationEventTrigger(
      'agent.question workspace=ws-b,ws-a bot=Juniper kind=terminal contains="needs review"'
    ) as AutomationAgentTrigger
    expect(rule).toMatchObject({
      workspace: ['ws-a', 'ws-b'],
      bot: ['juniper'],
      kind: 'terminal',
      textContains: 'needs review'
    })
    expect(parseAutomationEventTrigger(formatAgentTrigger(rule))).toEqual(rule)
    expect(() => parseAutomationEventTrigger('agent.finished kind=pane')).toThrow(/kind=/)
  })
})
