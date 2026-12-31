// BAD-1112: an agent.* rule saved the way the CLI saves it, over the real automation.create (its
// params schema and the bot connector check), for a bot with no connectors; one agent finish then
// starts it once through the real source and run service, and the ledger file is written.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { parseAutomationEventTrigger } from '../../../cli/automations/automation-event-trigger-spec'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import { fakeResults, fakeSessions, seedBot } from '../../automations/bot-automation.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AgentEventSource } from './agent-event-source'
import {
  AGENT_EVENT_LEDGER_FILE_NAME,
  AgentEventLedger,
  setActiveAgentEventLedger
} from './agent-event-ledger'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-agent-event-bot-create-'))
})
afterEach(async () => {
  setActiveAgentEventLedger(null)
  await closeTestStores()
  removeTreeSync(testState.dir)
  vi.restoreAllMocks()
})

describe('an agent.* rule for a bot with no connectors', () => {
  it('saves over automation.create, trips once and writes the ledger; a Slack rule is refused', async () => {
    const store = await createStore()
    const bot = seedBot(store, { name: 'Tessera' })
    expect(bot.slack ?? null).toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
    const runtime = new OrcaRuntimeService(store as never)
    const dispatcher = new RpcDispatcher({ runtime, methods: [...AUTOMATION_METHODS] })
    const create = (name: string, spec: string) =>
      dispatcher.dispatch(
        {
          id: `req-${name}`,
          authToken: 'tok',
          method: 'automation.create',
          params: {
            name,
            prompt: 'NO_REPLY',
            agentId: bot.agent,
            bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' },
            workspaceMode: 'existing',
            ...EVENT_ONLY_SCHEDULE,
            on: [parseAutomationEventTrigger(spec)]
          }
        },
        { caller: { kind: 'desktop' } }
      )

    await expect(create('watch', 'agent.finished kind=chat')).resolves.toMatchObject({ ok: true })
    await expect(create('mentions', 'slack.mentioned')).resolves.toMatchObject({
      ok: false,
      error: {
        message: expect.stringContaining(
          'Tessera has no Slack connector, so slack.mentioned would never start it.'
        )
      }
    })
    expect(store.listAutomations().map((automation) => automation.name)).toEqual(['watch'])
    const auto = store.listAutomations()[0]!

    const service = new AutomationService(store, {
      tickMs: 60_000,
      botDispatcher: createBotAutomationDispatcher(
        fakeSessions(),
        fakeResults().results,
        undefined,
        () => BOT_WORK_CHOICE_DEFAULTS
      )
    })
    const ledgerPath = join(testState.dir, AGENT_EVENT_LEDGER_FILE_NAME)
    const ledger = new AgentEventLedger(ledgerPath)
    setActiveAgentEventLedger(ledger)
    const source = new AgentEventSource({
      automations: () => store.listAutomations(),
      runsOf: (id) => store.listAutomationRuns(id),
      bots: () => store.getBots(),
      runForEvent: (id, event, gate) => service.runForEvent(id, event, gate),
      maxDepth: () => 3,
      now: () => Date.now(),
      ledger
    })
    // A chat in the bot's own home finishes a turn; the same occurrence again starts nothing.
    const finished = {
      event: 'finished' as const,
      kind: 'chat' as const,
      agentId: 'chat-home',
      occurrenceId: 't1',
      title: 'Work',
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      bot: { id: bot.id, name: bot.name },
      detail: 'done',
      occurredAt: Date.now()
    }
    await source.deliver(finished)
    await source.deliver(finished)
    await vi.waitFor(() => expect(store.listAutomationRuns(auto.id)).toHaveLength(1))
    expect(store.listAutomationRuns(auto.id)[0]?.event).toMatchObject({
      source: 'agent',
      event: 'finished'
    })
    ledger.flush()
    const written = JSON.parse(readFileSync(ledgerPath, 'utf8'))
    expect(written.starts).toHaveLength(1)
    expect(written.streaks).toEqual({ [auto.id]: 1 })
    service.stop()
  })
})
