// BAD-1543: an agent's Run now is held by Pause all and the automation's spend cap as a scheduled run
// is; a person's is not. Through the real automation.runNow method and dispatcher, the real
// AutomationService, store and bot dispatch (the chat start is a fake), the real Pause all switch in
// a temporary data folder, and the real cap scopes and usage ledger.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { readAgentGuardSettings } from '../../../shared/fork/agent-guards'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { forkAgentAskedForRun } from './manual-run-caller'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { noClientBrowserPages } from '../../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import type { RpcContext } from '../../runtime/rpc/core'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { FORK_AGENT_GUARDS_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-guards'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import {
  configureAgentGuardScopes,
  loadAgentGuardScopeState
} from '../agent-guards/agent-guards-scopes'
import { automationCapsFile } from '../agent-guards/automation-caps-state'
import {
  forkUsageLedgerObserveClaudeEvent,
  installForkUsageLedgerService
} from '../usage-ledger/usage-ledger-service'
import { assistantFrame } from '../usage-ledger/usage-ledger-fixtures'
import { runAsForkDeputy } from '../deputy/deputy-grant'
import { withFlatParts } from '../flat-runtime.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const flushes: (() => void)[] = []

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-manual-run-caller-'))
  resetForkPauseAllCacheForTests()
})

afterEach(async () => {
  for (const flush of flushes.splice(0)) {
    flush()
  }
  await writeForkPauseAll(false, { by: 'test' })
  resetForkPauseAllCacheForTests()
  await closeTestStores()
  removeTreeSync(testState.dir)
})

type Ask = {
  caller: RpcCallerIdentity
  clientKind?: 'mobile'
  deputy?: true
  callerScope?: RpcCallerScope
}

const LEA = 'acct-lea'
const leasScope = {
  kind: 'bot-share',
  botId: '',
  accountId: LEA,
  workspaceTier: true
} as const
/** BAD-2323: somebody the bot is shared with, in the window of their own Orca. */
const TEAMMATE: Ask = {
  caller: { kind: 'paired-device', deviceId: 'leas' },
  callerScope: leasScope
}

const PERSONS: [string, Ask][] = [
  ['the Orca window', { caller: { kind: 'desktop' } }],
  ['the phone', { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }],
  [
    "the owner looking at a teammate's workspace",
    { caller: { kind: 'desktop' }, callerScope: { ...leasScope, viewedBy: 'owner' } }
  ]
]
const AGENTS: [string, Ask, RegExp][] = [
  [
    'an agent on this host',
    { caller: { kind: 'local-cli' } },
    /An agent \(the orca CLI on this host/
  ],
  [
    'an agent on a paired computer',
    { caller: { kind: 'paired-device', deviceId: 'desk-1', agent: true } },
    /An agent \(the orca CLI on a paired computer\)/
  ],
  // A relayed deputy act arrives from the deputy's own Orca, not a CLI; the window stands in here.
  ['a teammate in their own window', TEAMMATE, /A teammate asked for this run with Run now/],
  [
    "the owner's deputy",
    { caller: { kind: 'desktop' }, deputy: true },
    /The owner's deputy, bot Ledger asked/
  ]
]

async function setup() {
  const store = createStore()
  const bot = seedBot(store, { name: 'Ledger' })
  const automation = seedBotAutomation(store, bot, { home: LEA }, { name: 'Morning summary' })
  const sessions = fakeSessions()
  const service = new AutomationService(store, {
    tickMs: 60_000,
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runNow reads only these runtime members (showAutomation since v1.4.316's WSL move check).
    runtime: withFlatParts({
      getRuntimeId: () => 'test-runtime',
      bots: {
        list: () => store.getBots(),
        enabled: () => true,
        shareRoles: { accessOf: () => 'full', roleOf: () => undefined, adminNames: () => [] }
      },
      browser: noClientBrowserPages,
      listAutomations: () => store.listAutomations(),
      showAutomation: (id: string) => store.listAutomations().find((entry) => entry.id === id),
      runAutomationNow: (id: string) => service.runNow(id)
    }) as never,
    methods: [...AUTOMATION_METHODS]
  })
  configureAgentGuardScopes({
    settings: () => readAgentGuardSettings(store.getSettings()),
    store: () => store
  })
  await loadAgentGuardScopeState(automationCapsFile(testState.dir, () => undefined))

  /** Run now as `ask`, then the run once its dispatch settles. */
  const runNow = async (ask: Ask) => {
    const send = () =>
      dispatcher.dispatch(
        {
          id: 'req',
          authToken: 'tok',
          method: 'automation.runNow',
          params: { id: automation.id }
        },
        {
          caller: ask.caller,
          ...(ask.clientKind ? { clientKind: ask.clientKind } : {}),
          ...(ask.callerScope?.kind === 'bot-share'
            ? { callerScope: { ...ask.callerScope, botId: bot.id } }
            : {})
        }
      )
    const response = await (ask.deputy
      ? runAsForkDeputy({ bot: 'Ledger', botId: bot.id }, send)
      : send())
    expect(response).toMatchObject({ ok: true })
    const runId = (response as { result: { run: { id: string } } }).result.run.id
    await vi.waitFor(() => {
      const run = store.listAutomationRuns(automation.id).find((entry) => entry.id === runId)
      expect(run?.status).not.toMatch(/^(pending|dispatching)$/)
    })
    return store.listAutomationRuns(automation.id).find((entry) => entry.id === runId)!
  }

  /** Sets a $5 daily cap and spends $15 in one finished run's chat. */
  const spendPastTheCap = async () => {
    const cap = FORK_AGENT_GUARDS_METHODS.find((m) => m.name === 'fork.guards.automationCap')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads no context.
    await cap.handler(cap.params.parse({ id: automation.id, day: 5 }), {} as RpcContext)
    // ast-grep-ignore: test-no-wall-clock -- the run must fall in today's cap window, which the app reads from its own clock.
    const run = store.parts.automations.createAutomationRun(
      store.listAutomations()[0]!,
      Date.now(),
      'scheduled'
    )
    store.parts.automations.updateAutomationRun({
      runId: run.id,
      status: 'dispatched',
      sessionKind: 'chat',
      chatSessionId: 'spent-chat'
    })
    flushes.push(
      installForkUsageLedgerService({
        filePath: join(testState.dir, 'ledger.json'),
        readSettings: () => undefined,
        chatMeta: () => undefined
      })
    )
    forkUsageLedgerObserveClaudeEvent({
      type: 'message',
      sessionId: 'spent-chat',
      message: assistantFrame({ id: 'msg_1', output: 1_000_000 })
    })
  }
  return { service, sessions, runNow, spendPastTheCap }
}

describe("an agent's Run now under Pause all (BAD-1543)", () => {
  it.each(AGENTS)('starts no turn when %s asks, and says why', async (_who, ask, named) => {
    const { service, sessions, runNow } = await setup()
    await writeForkPauseAll(true, { by: 'test' })
    const run = await runNow(ask)
    expect(run.status).toBe('skipped_unavailable')
    expect(run.error).toMatch(/^Paused by pause-all: nothing unattended starts/)
    expect(run.error).toMatch(named)
    expect(forkAgentAskedForRun(run)).toBe(true)
    expect(sessions.startConversation).not.toHaveBeenCalled()
    service.stop()
  })

  it.each(PERSONS)('starts as before when %s asks', async (_who, ask) => {
    const { service, sessions, runNow } = await setup()
    await writeForkPauseAll(true, { by: 'test' })
    const run = await runNow(ask)
    expect(run.status).not.toBe('skipped_unavailable')
    expect(forkAgentAskedForRun(run)).toBe(false)
    expect(sessions.startConversation).toHaveBeenCalledTimes(1)
    service.stop()
  })
})

describe("an agent's Run now past the automation's spend cap (BAD-1543)", () => {
  it('starts no turn for an agent and says the cap held it; a person still starts it', async () => {
    const { service, sessions, runNow, spendPastTheCap } = await setup()
    await spendPastTheCap()
    for (const [, ask, named] of AGENTS) {
      const held = await runNow(ask)
      expect(held.status).toBe('skipped_unavailable')
      expect(held.error).toMatch(/daily spend cap of \$5\.00/)
      expect(held.error).toMatch(named)
    }
    expect(sessions.startConversation).not.toHaveBeenCalled()

    const ran = await runNow(PERSONS[0]![1])
    expect(ran.status).not.toBe('skipped_unavailable')
    expect(sessions.startConversation).toHaveBeenCalledTimes(1)
    service.stop()
  })
})
