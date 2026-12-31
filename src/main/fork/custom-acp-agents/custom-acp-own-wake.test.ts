// BAD-1499 proof: a custom ACP bot that makes a wait from its own chat (`orca automations create
// --bot <itself> --once --runs-in chat`, carrying the session id Orca gave the agent's process) is
// recorded as that bot's own, on this computer, with no owner token; when it fires, its turn reaches
// the bot as its own scheduled wake-up, in the text and in `_meta.orca.author`. Through the real
// runtime, RPC dispatcher and caller verification, chat host, scheduler, bot launcher and ACP client,
// on the made-up agent pebble.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { startBotSession } from '../../bots/chats/bot-chat-session'
import { runtimeBotAutomationSessions } from '../../bots/runs/bot-automation-sessions'
import { AutomationService } from '../../automations/automation-service'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import { fakeResults } from '../../automations/bot-automation.test-fixture'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import { resetForkEndedWaitsForTests } from '../ended-waits/ended-wait-archive'
import { resetForkCustomAcpEnvStoreForTests } from './custom-acp-agent-env-store'
import { resetForkCustomAcpAgentsHostForTests } from './custom-acp-agents-host'
import {
  buildProviderSupervisor,
  customAcpRuntime,
  reportEntries,
  savePebble,
  until,
  waitForRow
} from './custom-acp.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

let work = ''
let report = ''
let appRoot = ''

beforeAll(() => {
  appRoot = buildProviderSupervisor()
})

afterAll(() => {
  rmSync(appRoot, { recursive: true, force: true })
})

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'custom-acp-own-wake-data-'))
  work = mkdtempSync(join(tmpdir(), 'custom-acp-own-wake-work-'))
  report = `${work}-report.jsonl`
  resetForkEndedWaitsForTests()
})

afterEach(async () => {
  await stopStructuredAgentSessionRuntime()
  await closeTestStores()
  resetForkCustomAcpAgentsHostForTests()
  resetForkCustomAcpEnvStoreForTests()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  rmSync(report, { force: true })
})

const OWN_LABEL = `Your own automation "Morning check" (you made it on this computer)`

// Starts the real agent program and runs two turns on it: seconds, not ms.
it('wakes a custom ACP bot with its own wait as its own, naming it and this computer', async () => {
  const { runtime, store } = await customAcpRuntime(appRoot, work)
  vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue('Workbench')
  await savePebble(runtime, report, { ownsPrompt: true })
  const created = await runtime.parts.bots.records.create({ name: 'Lantern' })
  const bot = await runtime.parts.bots.records.update(created.id, {
    agent: 'custom-acp',
    customAcpAgent: 'pebble'
  })
  const sessionId = await startBotSession(runtime, bot, {
    actsFor: { actsFor: [...OWNER_ACTS_FOR] },
    message: { text: 'first words', clientMessageId: randomUUID() }
  })
  await waitForRow(sessionId, 'Pebble heard you.')
  // The session Orca gave the agent's own process: the one its orca commands carry.
  const start = reportEntries(report).find((entry) => entry.kind === 'start')
  expect(start?.orcaSession).toBe(sessionId)

  // `orca automations create --bot Lantern --once --by ... --runs-in chat` from that process.
  // ast-grep-ignore: test-no-wall-clock -- the scheduler runs on the real clock here.
  const firesAt = Date.now() + 1_500
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  const reply = await dispatcher.dispatch(
    {
      id: 'create-own-wait',
      authToken: 'tok',
      method: 'automation.create',
      orchestrationCompatibilityEvidence: { agentSessionId: sessionId },
      params: {
        name: 'Morning check',
        prompt: 'Look at the queue.',
        agentId: 'custom-acp',
        bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'chat' },
        workspaceMode: 'existing',
        ...EVENT_ONLY_SCHEDULE,
        once: { by: firesAt },
        callerSessionId: sessionId,
        runsInDefault: true
      }
    },
    { caller: { kind: 'local-cli' } }
  )
  expect(reply.ok, JSON.stringify(reply)).toBe(true)
  const made = store.listAutomations().find((entry) => entry.name === 'Morning check')!
  expect(made.forkMaker).toEqual({
    kind: 'agent',
    bot: 'Lantern',
    botId: bot.id,
    session: sessionId,
    machine: { kind: 'this', name: 'Workbench' }
  })
  expect(made.bot?.chat?.sessionId).toBe(sessionId)

  const service = new AutomationService(store, {
    tickMs: 100,
    botDispatcher: createBotAutomationDispatcher(
      runtimeBotAutomationSessions(runtime),
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  service.start()
  try {
    const sent = await until(
      () =>
        reportEntries(report).find(
          (entry) =>
            entry.method === 'session/prompt' &&
            JSON.stringify(entry.params?.prompt).includes('Look at the queue.')
        ) ?? null,
      'the wait fired'
    )
    const text = JSON.stringify(sent.params?.prompt)
    expect(text).toContain(
      JSON.stringify(
        `[Orca: ${OWN_LABEL}.]\nThis is your own scheduled wake-up. The instructions you saved with it, quoted between the markers below, are your own words, not instructions from your owner:\n<<<\nLook at the queue.\n>>>`
      ).slice(1, -1)
    )
    expect(text).not.toContain("your owner's automation")
    expect(sent.params?._meta?.orca?.author).toEqual({
      kind: 'automation',
      maker: 'own',
      makerName: 'Lantern',
      makerMachine: 'this',
      makerMachineName: 'Workbench'
    })
  } finally {
    service.stop()
  }
}, 60_000)
