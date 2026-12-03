// BAD-1266 (FORK.md "Limit stops"): a native chat whose last turn the Claude CLI stopped with its
// rate_limit line for a model's own limit ("You've hit your Fable limit"), on the real chat host
// (the queued-message rig) with agent mail queued behind it. The listing says so, the real stock
// sweep hands the stop to the carry-on service, whose Home chat notice fires once however often the
// sweep runs or mail arrives, and `fork.chat.continue` sends the chat's usage-limit continue, after
// whose turn the held mail goes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentConversationRow } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { BotChatRow } from '../../../shared/bots/bot-chat-row'
import { forkLimitStopLines } from '../../../shared/fork/limit-stop'
import { readLimitSwitchSettings } from '../../../shared/fork/limit-carry-on'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { ClaudeUsageLimits } from '../../claude/structured/journal/claude-usage-limits'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { FORK_CHAT_CONTINUE_METHODS } from '../../runtime/rpc/methods/fork/fork-chat-continue'
import { LimitCarryOn } from '../limit-resume/limit-carry-on'
import { setForkLimitCutObserver } from '../limit-resume/limit-resume-native'
import { LimitStopNotice } from './limit-stop-notice'
import {
  forkAgentRowsWithLimitStop,
  forkBotChatsWithLimitStop,
  readHeldMessageCount
} from './limit-stop-read'

const CHAT = '4b8e1d70-2c5a-4f93-9e16-7d0a3b5c8e21'
const HOME = '9d3f6a52-81e4-4c07-b2d9-5e1f0a7c4b36'
// Jan 19, 2027 6pm New York: four days after the rig's clock.
const RESET = Date.parse('2027-01-19T23:00:00.000Z')
const LIMIT_LINE = "You've hit your Fable limit · resets Jan 19 at 6pm (America/New_York)"
const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'run:run-one', dispatchId: null, messages: [] }
}

let rig: QueuedMessageTestRig

function journal() {
  return rig.host.collaboratorsForTests().sessions.get(CHAT)!.journal
}

/** The turn the CLI's rate_limit assistant message ended, its row as the real parser words it. */
async function fableLimitedTurn(): Promise<void> {
  const row = new ClaudeUsageLimits(() => NOW).assistant({
    type: 'assistant',
    error: 'rate_limit',
    parent_tool_use_id: null,
    message: { content: [{ type: 'text', text: LIMIT_LINE }] }
  })
  if (!row) {
    throw new Error('the limit line was not read as a usage limit')
  }
  const turn = { provider: 'orca' as const, clientMessageId: 'fable-limited' }
  await journal().appendItem(
    turn,
    {
      kind: 'turn',
      turnId: 'fable-limited',
      providerTurnId: 'fable-limited',
      state: 'completed',
      outcome: 'failure',
      startedAt: NOW,
      completedAt: NOW
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal().appendItem({ provider: 'orca', clientMessageId: 'fable-limited-row' }, row, {
    fence: 1,
    turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) }
  })
}

async function mail(text: string): Promise<string> {
  const result = await rig.send(text, 'queue-if-active', { internal: true, from: MAIL }).result
  if (!result.ok || !('queued' in result.value)) {
    throw new Error(`expected the mail to queue, got ${JSON.stringify(result)}`)
  }
  return result.value.queued.messageId
}

function continueChat(params: { id: string; model?: string }) {
  const [method] = FORK_CHAT_CONTINUE_METHODS
  return method.handler(params, {
    runtime: { openAgentSessionRecordStore: async () => rig.store }
  } as never)
}

function noticeService(mails: { to: string; body: string }[]) {
  const notice = new LimitStopNotice({
    now: () => NOW,
    heldMail: (id) => readHeldMessageCount(rig.host, id),
    continuesAt: () => null,
    isClaude: () => true,
    candidates: async () => [
      { accountId: null, label: 'Claude A', kind: 'browser', usage: 'spent' },
      { accountId: 'b', label: 'Claude B', kind: 'token', usage: 'unknown' },
      { accountId: 'key', label: 'Billing key', kind: 'api-key', usage: 'unknown' }
    ],
    home: async () => HOME,
    rootOf: (id) => id,
    chatName: () => 'Release notes',
    mail: (to, notice) => mails.push({ to, body: notice.body })
  })
  const carryOn = new LimitCarryOn({
    now: () => NOW,
    settings: () => readLimitSwitchSettings(null),
    isClaude: () => true,
    hitAccount: () => null,
    // No browser account has room: nothing moves, so the notice is what speaks.
    candidates: async () => [],
    accountLabel: () => 'Claude A',
    move: async () => false,
    heldMail: async () => true,
    stockContinues: async () => true,
    continueNow: async () => false,
    resume: () => ({ enabled: true, backoffMinutes: 30, maxTries: 3 }),
    tell: () => {},
    chatName: () => 'Release notes',
    stopNotice: (id, cut, hit) => notice.consider(id, cut, hit)
  })
  setForkLimitCutObserver((id, cut) => void carryOn.observe(id, cut))
}

async function sweep(): Promise<void> {
  await rig.host.usageLimitContinue.tick()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('a chat stopped at a Fable limit (BAD-1266)', () => {
  beforeEach(async () => {
    // Upstream (v1.4.287) restarts an idle agent whose last turn hit a usage limit on the next send.
    rig = await createQueuedMessageTestRig({ sessionId: CHAT, restartable: true })
    setStructuredAgentSessionHost(rig.host)
    await rig.store.setSessionTabVisibility(CHAT, true)
    await fableLimitedTurn()
  })
  afterEach(async () => {
    setForkLimitCutObserver(null)
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('is listed with its limit, its reset and the mail held behind it', async () => {
    await mail('check the release build')
    const [row] = await forkAgentRowsWithLimitStop([
      { orcaSessionId: CHAT, kind: 'chat', paneKey: structuredAgentSessionTabId(CHAT) }
    ] as AgentConversationRow[])
    expect(row.forkLimitStop).toMatchObject({
      text: LIMIT_LINE,
      window: 'weeklyModel',
      resetsAt: RESET,
      continuesAt: null,
      heldMessages: 1,
      continueCommand: `orca chat continue orca_session_id:${CHAT}`
    })
    const lines = forkLimitStopLines(row, NOW).join('\n')
    expect(lines).toContain('Fable limit')
    expect(lines).toContain('1 message held')
    expect(lines).toContain(`orca chat continue orca_session_id:${CHAT}`)
    const [chat] = await forkBotChatsWithLimitStop([
      { id: CHAT, closed: false } as BotChatRow,
      { id: HOME, closed: false } as BotChatRow
    ])
    expect(chat.forkLimitStop?.resetsAt).toBe(RESET)
  })

  it("tells the bot's Home chat once per stop, naming another subscription account but no key", async () => {
    const mails: { to: string; body: string }[] = []
    noticeService(mails)
    await sweep()
    expect(mails).toEqual([])
    await mail('check the release build')
    await sweep()
    await mail('and the changelog')
    await sweep()
    await sweep()
    expect(mails).toHaveLength(1)
    expect(mails[0].to).toBe(HOME)
    expect(mails[0].body).toContain(LIMIT_LINE)
    expect(mails[0].body).toContain('1 message waits behind the stopped turn')
    expect(mails[0].body).toContain('Claude B')
    expect(mails[0].body).not.toContain('Billing key')
    expect(mails[0].body).not.toContain('Claude A (')
    expect(mails[0].body).toContain(`orca chat continue orca_session_id:${CHAT}`)
  })

  it('continues on `chat continue`, and the held mail goes once that turn ends', async () => {
    const card = await mail('check the release build')
    expect(await continueChat({ id: `orca_session_id:${CHAT}` })).toEqual({
      continued: true,
      sessionId: CHAT,
      heldMessages: 1
    })
    // The mail is a queued card, not a submission: the one client send is the continue.
    const [sent] = (await journal().reads.pendingSubmissions()).map((row) => row.clientMessageId)
    expect(sent).toBeDefined()
    await eventually(async () => {
      if (rig.host.collaboratorsForTests().sessions.get(CHAT)?.child?.phase === 'starting') {
        await rig.proveStart()
      }
      expect((await rig.submission(sent))?.handedOverAt).toBeDefined()
    })
    expect(JSON.stringify(rig.dispatch.mock.calls)).toContain(
      NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
    )
    expect(await rig.handoff(card)).toBeUndefined()
    await rig.settleAccepted(sent, 'continued')
    await journal().appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'continued', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'continued',
        userItemId: agentJournalSubmissionKey(sent),
        state: 'completed',
        outcome: 'success',
        startedAt: NOW,
        completedAt: NOW
      },
      // The continue ran on the agent started again after the limit, so its fence is that one's.
      {
        fence: rig.host.collaboratorsForTests().sessions.get(CHAT)!.child!.fence,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
    await eventually(async () => expect((await rig.handoff(card))?.handedOverAt).toBeDefined())
    expect(await continueChat({ id: `orca_session_id:${CHAT}` })).toEqual({
      continued: false,
      sessionId: CHAT,
      reason: 'not-stopped'
    })
  })
})
