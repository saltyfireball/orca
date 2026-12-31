// BAD-873 proof: a bot on a custom ACP agent, through the real runtime, bot store, bot chat start,
// bot instructions, session host and ACP client, on the made-up agent pebble. Its persona reaches the
// agent only where the agent takes a system prompt; an agent that keeps its own gets the bot rules
// alone; and Pause all holds the bot chat's mail until resume-all. BAD-2042: the bot is put on pebble
// through the real bots.update RPC and this host's real agent choices, which never list custom-acp.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RequestOutcome from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { agentQuestionNotices } from '../../runtime/rpc/methods/orchestration/messaging/agent-question-notices'
import {
  chatTurnRunning,
  type ObservedChatStateReader
} from '../../native-chat/agent-session-wire/observations/chat-turn-running'
import { startBotSession } from '../../bots/chats/bot-chat-session'
import { botHomeFolder } from '../../bots/workspaces/bot-home'
import { botRulesBlock } from '../../bots/turns/bot-preamble'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  countForkPauseAllHeldMail,
  resetForkPauseAllBotMailForTests
} from '../pause-all/pause-all-bot-mail'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { resetForkCustomAcpEnvStoreForTests } from './custom-acp-agent-env-store'
import { resetForkCustomAcpAgentsHostForTests } from './custom-acp-agents-host'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from '../../bots/requests/bot-request-view'
import {
  buildProviderSupervisor,
  callCustomAcp,
  customAcpRuntime,
  openJournalSlot,
  reportEntries,
  requireHost,
  savePebble,
  sendChat,
  until,
  waitForRow
} from './custom-acp.test-fixture'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import type { Bot } from '../../../shared/bot-types'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../../runtime/rpc/methods/bots'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

// Lets one test hold the turn-end hook back, so the question reconciler decides before it.
const turnEndHook = vi.hoisted(() => ({ held: false }))
vi.mock(
  '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome',
  async (original) => {
    const real = await original<typeof RequestOutcome>()
    return {
      ...real,
      settleBotRequestTurn: (...args: Parameters<typeof real.settleBotRequestTurn>) =>
        turnEndHook.held ? Promise.resolve() : real.settleBotRequestTurn(...args)
    }
  }
)

const SOUL = '# Lantern\n\nMade-up soul: answers like a patient lighthouse keeper.\n'

let work = ''
let report = ''
let appRoot = ''

beforeAll(() => {
  appRoot = buildProviderSupervisor()
})

afterAll(() => {
  rmSync(appRoot, { recursive: true, force: true })
})

const requests = (method: string) =>
  reportEntries(report).filter((entry) => entry.method === method)

/** `bots.update` as the window and the CLI send it, through the real RPC dispatcher. */
async function rpcUpdateBot(
  runtime: OrcaRuntimeService,
  botId: string,
  updates: Record<string, unknown>
): Promise<Bot> {
  const update = BOT_METHODS.filter((method) => method.name === 'bots.update')
  const dispatcher = new RpcDispatcher({ runtime, methods: update })
  const response = await dispatcher.dispatch({
    id: '1',
    authToken: 'tok',
    method: 'bots.update',
    params: { botId, updates }
  })
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.update answers with the saved bot.
  return (response.result as { bot: Bot }).bot
}

/** A bot on pebble, its SOUL.md made up, and its chat started with a first message. */
async function botOnPebble(
  saved: Record<string, unknown>
): Promise<{ runtime: OrcaRuntimeService; sessionId: string }> {
  const { runtime } = await customAcpRuntime(appRoot, work)
  await savePebble(runtime, report, saved)
  const created = await runtime.parts.bots.records.create({ name: 'Lantern' })
  const bot = await rpcUpdateBot(runtime, created.id, {
    agent: 'custom-acp',
    customAcpAgent: 'pebble'
  })
  expect(bot.customAcpAgent).toBe('pebble')
  writeFileSync(join(botHomeFolder(bot), 'SOUL.md'), SOUL)
  const sessionId = await startBotSession(runtime, bot, {
    actsFor: { actsFor: [...OWNER_ACTS_FOR] },
    message: { text: 'hello pebble', clientMessageId: randomUUID() }
  })
  return { runtime, sessionId }
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'custom-acp-bot-data-'))
  work = mkdtempSync(join(tmpdir(), 'custom-acp-bot-work-'))
  report = `${work}-report.jsonl`
  resetForkPauseAllCacheForTests()
  turnEndHook.held = false
})

afterEach(async () => {
  await stopStructuredAgentSessionRuntime()
  await closeTestStores()
  resetForkCustomAcpAgentsHostForTests()
  resetForkCustomAcpEnvStoreForTests()
  resetForkPauseAllBotMailForTests()
  resetForkPauseAllCacheForTests()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
  rmSync(report, { force: true })
})

describe('a bot on a custom ACP agent', () => {
  it('refuses a custom agent this host has not saved, or has removed, by its name', async () => {
    const { runtime } = await customAcpRuntime(appRoot, work)
    const created = await runtime.parts.bots.records.create({ name: 'Lantern' })
    const onTo = (name?: string) =>
      rpcUpdateBot(runtime, created.id, {
        agent: 'custom-acp',
        ...(name ? { customAcpAgent: name } : {})
      })
    await expect(onTo('driftwood')).rejects.toThrow('"driftwood"')
    await expect(onTo()).rejects.toThrow('orca agent custom list')
    await savePebble(runtime, report, { ownsPrompt: true })
    await callCustomAcp(runtime, 'fork.customAcpAgents.remove', { name: 'pebble' })
    await expect(onTo('pebble')).rejects.toThrow('"pebble"')
    expect(runtime.parts.bots.records.list().find((bot) => bot.id === created.id)?.agent).not.toBe(
      'custom-acp'
    )
  }, 60_000)

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it('sends an agent that keeps its own persona the bot rules only, never SOUL.md', async () => {
    const { sessionId } = await botOnPebble({ ownsPrompt: true })
    await waitForRow(sessionId, 'Pebble heard you.')
    const opened = requests('session/new')[0]?.params
    expect(opened?._meta?.orca?.context).toBe(botRulesBlock('custom-acp'))
    expect(opened?._meta?.orca?.systemPrompt).toBeUndefined()
    expect(JSON.stringify(reportEntries(report))).not.toContain('lighthouse keeper')
  }, 60_000)

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it('gives SOUL.md as the system prompt to an agent that takes one', async () => {
    const { sessionId } = await botOnPebble({ env: { PEBBLE_TAKES_SYSTEM_PROMPT: '1' } })
    await waitForRow(sessionId, 'Pebble heard you.')
    const prompt = requests('session/new')[0]?.params?._meta?.orca?.systemPrompt
    expect(prompt).toContain('lighthouse keeper')
    expect(prompt).toContain(botRulesBlock('custom-acp').split('\n')[0])
  }, 60_000)

  // Starts the real agent program twice (before and after a host restart): seconds, not ms.
  it('sends the edited SOUL.md on a reopen, and does not repeat it in the next message', async () => {
    const { runtime, sessionId } = await botOnPebble({ env: { PEBBLE_TAKES_SYSTEM_PROMPT: '1' } })
    await waitForRow(sessionId, 'Pebble heard you.')
    await stopStructuredAgentSessionRuntime()
    writeFileSync(
      join(botHomeFolder(runtime.parts.bots.records.list()[0]!), 'SOUL.md'),
      '# Lantern\n\nNow a tide clerk.\n'
    )
    await openJournalSlot()
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    await sendChat(sessionId, 'are you still there')
    await until(() => (requests('session/prompt').length === 2 ? true : null), 'the resumed turn')
    expect(requests('session/load')[0]?.params?._meta?.orca?.systemPrompt).toContain('tide clerk')
    expect(JSON.stringify(requests('session/prompt')[1]?.params)).not.toContain('tide clerk')
  }, 60_000)

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it('refuses plainly when the agent takes no system prompt and does not keep its own', async () => {
    const { sessionId } = await botOnPebble({})
    await waitForRow(sessionId, '--owns-prompt')
    expect(requests('session/prompt')).toHaveLength(0)
  }, 60_000)

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it("holds the bot chat's mail while Pause all is on, and resume-all delivers it", async () => {
    const { runtime, sessionId } = await botOnPebble({ ownsPrompt: true })
    await waitForRow(sessionId, 'Pebble heard you.')
    await writeForkPauseAll(true, { by: 'test' })
    const mailbox = `orca_session_id:${sessionId}`
    runtime.parts.orchestration.getOrchestrationDb().messages.insertMessage({
      from: 'term_made_up_worker',
      to: mailbox,
      subject: 'The tide table changed',
      body: 'Check the new tide table.',
      type: 'status'
    })
    runtime.parts.mail.deliverPendingMessagesForHandle(mailbox)
    // ast-grep-ignore: test-no-real-time-wait -- nothing signals a mail that was not sent, so the hold is proven over a window.
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500))
    expect(requests('session/prompt')).toHaveLength(1)
    expect(countForkPauseAllHeldMail(runtime)).toBe(1)
    await writeForkPauseAll(false, { by: 'test' })
    await until(
      () => (requests('session/prompt').length === 2 ? true : null),
      'the mail at resume-all'
    )
    expect(JSON.stringify(requests('session/prompt')[1]?.params)).toContain('tide table')
  }, 60_000)

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it.each(['question', 'handoff'] as const)(
    'sends its final message as the answer to a %s another bot asked',
    async (purpose) => {
      const { runtime, sessionId } = await botOnPebble({ ownsPrompt: true })
      await waitForRow(sessionId, 'Pebble heard you.')
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const toBotId = runtime.parts.bots.records.list()[0]?.id ?? ''
      const runId = db.runs.createRun({
        objective: 'asker',
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
      }).id
      const record: BotRequestRecord = {
        fromBotId: 'asker',
        fromBotName: 'Asker',
        toBotId,
        toBotName: 'Lantern',
        purpose,
        depth: 1,
        askers: [],
        request: null,
        conversation: null
      }
      const mailbox = `orca_session_id:${sessionId}`
      const admitted = db.botRequests.admitBotRequest({
        rootKey: 'tide',
        fromBotId: 'asker',
        toBotId,
        purpose,
        depth: 1,
        record: JSON.stringify(record),
        message: {
          from: `run:${runId}`,
          to: mailbox,
          subject: 'When is the tide in?',
          body: 'When is the tide in?',
          type: purpose,
          runId
        }
      })
      if (admitted.kind !== 'sent') {
        throw new Error(`not admitted: ${admitted.kind}`)
      }
      runtime.parts.mail.deliverPendingMessagesForHandle(mailbox)
      await until(
        () => (requests('session/prompt').length === 2 ? true : null),
        'the request reaching the agent'
      )
      const sent = (): { to_handle: string; body: string }[] =>
        db.db
          .prepare('SELECT to_handle, body FROM messages WHERE from_handle = ?')
          .all(mailbox)
          .flatMap((row) =>
            typeof row.to_handle === 'string' && typeof row.body === 'string'
              ? [{ to_handle: row.to_handle, body: row.body }]
              : []
          )
      const answer = await until(() => sent()[0] ?? null, 'the final message sent as the answer')
      expect(answer).toEqual({ to_handle: `run:${runId}`, body: 'Pebble heard you.' })
      expect(db.botRequestOutcomes.getBotRequestOutcome(admitted.message.id)).toBe('answered')
      expect(sent()).toHaveLength(1)
    },
    60_000
  )

  // Starts the real agent program under Orca's supervisor and the real chat host: seconds, not ms.
  it('answers a held question before the reconciler words its notice, when the turn-end hook is late', async () => {
    const { runtime, sessionId } = await botOnPebble({ ownsPrompt: true })
    await waitForRow(sessionId, 'Pebble heard you.')
    turnEndHook.held = true
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const toBotId = runtime.parts.bots.records.list()[0]?.id ?? ''
    const runId = db.runs.createRun({
      objective: 'asker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
    }).id
    const mailbox = `orca_session_id:${sessionId}`
    const admitted = db.botRequests.admitBotRequest({
      rootKey: 'tide',
      fromBotId: 'asker',
      toBotId,
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({
        fromBotId: 'asker',
        fromBotName: 'Asker',
        toBotId,
        toBotName: 'Lantern',
        purpose: 'question',
        depth: 1,
        askers: [],
        request: null,
        conversation: null
      } satisfies BotRequestRecord),
      message: {
        from: `run:${runId}`,
        to: mailbox,
        subject: 'When is the tide in?',
        body: 'When is the tide in?',
        type: 'question',
        runId
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`not admitted: ${admitted.kind}`)
    }
    runtime.parts.mail.deliverPendingMessagesForHandle(mailbox)
    await until(
      () => (requests('session/prompt').length === 2 ? true : null),
      'the question reaching the agent'
    )
    let readChat: ObservedChatStateReader | undefined
    const stop = requireHost().subscribeTurnCompletions({
      id: 'test-reconciler',
      emit: () => undefined,
      readsState: (read) => (readChat = read),
      onObserved: () => undefined,
      onClosed: () => undefined
    })
    // BAD-1897: the reconciler's own test that the taker stopped (its chatRunning), not only a
    // completed turn: a send still owed reads as running, and the fork then leaves it to the notice.
    await until(async () => {
      const state = await readChat?.(sessionId)
      return state &&
        state !== 'overtaken' &&
        state.latestRequest?.turnState === 'completed' &&
        !chatTurnRunning(state)
        ? true
        : null
    }, 'the chat reading as stopped')
    // The reconciler decides now, with the hook not yet run.
    const write = await agentQuestionNotices(
      runtime,
      `session:${sessionId}`,
      [admitted.message.id],
      async (id) => {
        const state = await readChat?.(id)
        return state && state !== 'overtaken' ? state : null
      }
    )
    write({
      messageId: admitted.message.id,
      taker: `session:${sessionId}`,
      kind: 'bot',
      takerStillReads: false
    })
    stop?.()
    const toAsker = db.db
      .prepare('SELECT body FROM messages WHERE to_handle = ?')
      .all(`run:${runId}`)
      .map((row) => row.body)
    expect(toAsker).toEqual(['Pebble heard you.'])
    expect(db.botRequestOutcomes.getBotRequestOutcome(admitted.message.id)).toBe('answered')
  }, 60_000)
})
