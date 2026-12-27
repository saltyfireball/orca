// BAD-1366 (FORK.md "Limit resume"): a tabless bot chat stopped at its weekly limit, on the real chat
// host (the queued-message rig) with the stock automatic continue on. `orca bot chats` says Orca
// continues it at the reset, so `orca limits list` lists it and `orca limits cancel` cancels it the
// way the chat's own "Don't continue" does: the stock sweep then says no continue will come, and
// `orca bot chats` no longer promises one. Before the fix the list read only chats with a tab.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotChatRow } from '../../../shared/bots/chats/bot-chat-row'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { readSavedUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { forkLimitResumeCancel, forkLimitResumeEntries } from '../limit-resume/limit-resume-service'
import { forkBotChatsWithLimitStop } from './limit-stop-read'

const CHAT = '6c1f9a24-7d3b-4e58-a0c2-91b7e4d5f803'
// Four days after the rig's clock, as a weekly limit's reset is.
const RESET = NOW + 4 * 24 * 60 * 60_000

let rig: QueuedMessageTestRig

async function botChat(): Promise<BotChatRow> {
  const listed: BotChatRow = {
    id: CHAT,
    title: 'Hourly sweep',
    lastActivityAt: NOW,
    lastAsked: null,
    lastSaid: null,
    home: false,
    self: false,
    closed: false
  }
  const [row] = await forkBotChatsWithLimitStop([listed])
  return row
}

async function stockDisposition(): Promise<string> {
  const cut = await readSavedUsageLimitCut(rig.host.deps.journalDatabase, CHAT)
  return rig.host.usageLimitContinue.disposition(CHAT, cut!.turnItemId)
}

describe('a tabless chat the stock sweep continues at its reset (BAD-1366)', () => {
  beforeEach(async () => {
    rig = await createQueuedMessageTestRig({
      sessionId: CHAT,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      }
    })
    setStructuredAgentSessionHost(rig.host)
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(CHAT)?.child?.phase).toBe('ready')
    )
    // A bot's sweep chat: open, with no tab.
    await rig.store.setSessionTabVisibility(CHAT, false, undefined, { background: true })
    expect(rig.store.listVisibleSessionIds()).not.toContain(CHAT)
    expect(rig.store.listBackgroundSessionIds()).toContain(CHAT)
    const { journal } = await rig.host.conversation(CHAT)
    const fence = rig.store.getRecord(CHAT)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  })
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('is listed by orca limits list with the time orca bot chats promises', async () => {
    const continuesAt = (await botChat()).forkLimitStop?.continuesAt
    expect(continuesAt).toBeGreaterThanOrEqual(RESET)
    expect(await stockDisposition()).toBe('pending')
    expect(await forkLimitResumeEntries()).toEqual([
      expect.objectContaining({
        id: `chat:${CHAT}`,
        kind: 'chat',
        sessionId: CHAT,
        resetsAt: RESET,
        resumeAt: continuesAt,
        state: 'parked'
      })
    ])
  })

  it('is cancelled by orca limits cancel as its own "Don\'t continue" is', async () => {
    const result = await forkLimitResumeCancel(`chat:${CHAT}`)
    expect(result.outcome).toBe('cancelled')
    expect(rig.store.getRecord(CHAT)?.usageLimitContinueCancel).toMatchObject({ resetsAt: RESET })
    // The stock sweep sends nothing for this stop now, and the listings agree.
    expect(await stockDisposition()).toBe('ended')
    expect((await botChat()).forkLimitStop?.continuesAt).toBeNull()
    expect(await forkLimitResumeEntries()).toEqual([
      expect.objectContaining({ id: `chat:${CHAT}`, state: 'cancelled' })
    ])
  })
})
