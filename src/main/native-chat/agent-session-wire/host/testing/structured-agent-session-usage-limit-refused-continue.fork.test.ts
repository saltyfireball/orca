// Fork (BAD-2021): the two ways a provider refuses an automatic continue after its send was accepted,
// on the real host, sweep and journal. The refusal never comes back through the sweep's own send.
import { afterEach, describe, expect, it } from 'vitest'
import { latestNativeChatUsageLimitCut } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { explainConfiguredCommandExit } from '../../../../claude/structured/startup/claude-command-start-failure'
import { createClaudeJournalTranslator } from '../../../../claude/structured/journal/claude-structured-journal-translation'
import {
  resetForkAgentGuardHoldsForTests,
  setForkAgentGuardHeld
} from '../../../../fork/agent-guards/agent-guards-holds'
import type { StructuredAgentSessionEventSink } from '../../journal-ingress/structured-agent-session-event-sink'
import {
  providerStartupFailureFact,
  withObservedProviderExit
} from '../../startup/structured-agent-session-failure-text'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const MINUTE = 60_000
// 08:01:22 UTC on 2027-01-15; the CLI's line names the minute alone.
const RESET = NOW + 82_000
const LIMIT_LINE = "You've hit your 5-hour limit \u00b7 resets 8:01am (UTC)"

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  resetForkAgentGuardHoldsForTests()
  await rig?.dispose()
  rig = undefined
})

/** The CLI exited before it answered, with nothing that says another start could go better. */
function exitedOnStart(): AgentSessionStartFailure {
  const exited = withObservedProviderExit(new Error('the agent exited 1'))
  return new AgentSessionStartFailure(exited, 'never', providerStartupFailureFact(exited))
}

/** The same exit as the Claude adapter words it when the agent has its own Command. */
const ownCommandExited = () =>
  explainConfiguredCommandExit(exitedOnStart(), {
    configuredProgram: 'agent-wrapper',
    prefixArgs: []
  })

/** A Claude chat whose turns the provider ends on a usage limit, read by the real translator. */
async function claudeChat() {
  let clock = NOW
  let startFailure: (() => unknown) | undefined
  let starts = 0
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    now: () => clock,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => ({
        ...(await scripted.acquire(input)),
        acquisitionGeneration: `process-${++starts}`
      }),
      open: async (input) => {
        if (startFailure) {
          throw await startFailure()
        }
        return scripted.open(input)
      }
    })
  })
  rig = current
  const { host, store } = current
  const ready = () =>
    eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
  await ready()
  await store.setSessionTabVisibility(SESSION, true)
  const journal = (await host.conversation(SESSION)).journal
  let bound: StructuredAgentSessionEventSink | undefined
  let translator: ReturnType<typeof createClaudeJournalTranslator> | undefined
  /** Each Claude process is read by its own translator; a continue starts a new one. */
  const process = () => {
    const sink = current.providerEvents()
    if (!translator || bound !== sink) {
      bound = sink
      translator = createClaudeJournalTranslator({ sink })
    }
    return translator
  }

  /** The provider's 429 for a message, as the CLI reports it. */
  const refuse = async (clientMessageId: string) => {
    const uuid = `echo-${clientMessageId}`
    await host.mutations.settleLateDispatch({
      sessionId: SESSION,
      clientMessageId,
      providerIdentity: { provider: 'claude', sessionId: THREAD, uuid }
    })
    const frame = (message: Record<string, unknown>, more: { startsTurn?: true } = {}) =>
      process().handle({
        type: 'message',
        sessionId: SESSION,
        message: { session_id: THREAD, parent_tool_use_id: null, ...message },
        observedAt: clock,
        ...more,
        ...(more.startsTurn ? { clientMessageId } : {})
      })
    frame(
      { type: 'user', uuid, message: { role: 'user', content: [{ type: 'text', text: 'go' }] } },
      { startsTurn: true }
    )
    frame({
      type: 'rate_limit_event',
      uuid: `event-${clientMessageId}`,
      rate_limit_info: {
        status: 'rejected',
        resetsAt: RESET / 1000,
        rateLimitType: 'five_hour',
        overageStatus: 'rejected',
        isUsingOverage: false
      }
    })
    frame({
      type: 'assistant',
      uuid: `line-${clientMessageId}`,
      error: 'rate_limit',
      message: { role: 'assistant', content: [{ type: 'text', text: LIMIT_LINE }] }
    })
    frame({
      type: 'result',
      uuid: `result-${clientMessageId}`,
      subtype: 'success',
      is_error: true,
      api_error_status: 429,
      terminal_reason: 'api_error',
      result: LIMIT_LINE
    })
    await eventually(async () => expect(await journal.reads.usageLimitCut()).not.toBeNull())
  }
  const published = () => current.host.readUsageLimitContinue(SESSION)
  const continues = async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    return page.page.submissions.filter(({ origin }) => origin === 'host')
  }
  const sentAt = async () =>
    (await continues()).map((send) => Number(send.clientMessageId.slice(0, 13)) - RESET)

  const first = await current.workingSend()
  await refuse(first)
  expect(await journal.reads.usageLimitCut()).toMatchObject({ resetsAt: RESET, chain: 0 })

  return {
    current,
    host,
    store,
    journal,
    refuse,
    published,
    continues,
    sentAt,
    ready,
    setClock: (at: number) => (clock = at),
    failStarts: (failure?: () => unknown) => (startFailure = failure),
    stopAgent: () =>
      host.serialize(SESSION, () =>
        host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      ),
    /** One background pass every 10 s, as the host runs them, each settled before the next. */
    runUntil: async (until: number, settled: () => Promise<void>) => {
      while (clock < until) {
        clock += 10_000
        await current.host.usageLimitContinue.tick()
        await settled()
      }
    },
    /** What a chat view draws the limit card from. */
    shownCut: async () => {
      const page = await host.history({ sessionId: SESSION, direction: 'tail' })
      return page.ok
        ? latestNativeChatUsageLimitCut(page.page.items, page.page.submissions)
        : undefined
    }
  }
}

/** Each continue has been rejected, none is still on its way. */
const allRejected = (chat: Awaited<ReturnType<typeof claudeChat>>) => () =>
  eventually(async () =>
    expect((await chat.continues()).every((send) => send.dispatchState === 'rejected')).toBe(true)
  )

/** The gaps between tries, to the 10 s pass. */
const gaps = (at: readonly number[]) => at.slice(1).map((time, index) => time - at[index]!)

describe('an automatic continue whose agent cannot start', () => {
  it.each([
    ['exits', exitedOnStart],
    ['exits under its own Command', ownCommandExited]
  ])('%s: tries again after 1, 2, 4 and 8 minutes, then gives up', async (_name, failure) => {
    const chat = await claudeChat()
    await chat.stopAgent()
    chat.failStarts(failure)
    chat.setClock(RESET + 10_000)
    await chat.runUntil(RESET + 20_000, allRejected(chat))
    expect(await chat.sentAt()).toEqual([20_000])
    expect(await chat.published()).toMatchObject({
      state: 'scheduled',
      retryAt: RESET + 20_000 + MINUTE
    })
    expect(await chat.shownCut()).toMatchObject({ resetsAt: RESET })

    await chat.runUntil(RESET + 30 * MINUTE, allRejected(chat))
    expect(gaps(await chat.sentAt())).toEqual([1, 2, 4, 8].map((minutes) => minutes * MINUTE))
    const read = await chat.published()
    expect(read?.state).toBe('failed')
    expect(read?.retryAt).toBeUndefined()
  })

  it('keeps its count over a restart of the host', async () => {
    const chat = await claudeChat()
    await chat.stopAgent()
    chat.failStarts(exitedOnStart)
    chat.setClock(RESET + 10_000)
    await chat.runUntil(RESET + 3 * MINUTE, allRejected(chat))
    const before = await chat.sentAt()
    expect(before).toEqual([20_000, 80_000])
    await chat.current.crashRestartHostFromDisk()
    await chat.runUntil(RESET + 190_000, allRejected(chat))
    expect(await chat.sentAt()).toEqual(before)
    expect(await chat.published()).toMatchObject({
      state: 'scheduled',
      retryAt: RESET + 80_000 + 2 * MINUTE
    })
  })

  it('goes on once the agent starts, and waits while a guard holds it', async () => {
    const chat = await claudeChat()
    await chat.stopAgent()
    chat.failStarts(exitedOnStart)
    chat.setClock(RESET + 10_000)
    await chat.runUntil(RESET + 20_000, allRejected(chat))
    setForkAgentGuardHeld([SESSION])
    await chat.runUntil(RESET + 5 * MINUTE, allRejected(chat))
    expect(await chat.sentAt()).toHaveLength(1)
    resetForkAgentGuardHoldsForTests()
    chat.failStarts()
    await chat.runUntil(RESET + 5 * MINUTE + 10_000, async () => {})
    await eventually(() => expect(chat.current.dispatch.mock.calls).toHaveLength(2))
    // This one may have reached the agent, so nothing is sent again while it is out.
    await chat.runUntil(RESET + 20 * MINUTE, async () => {})
    expect(await chat.sentAt()).toHaveLength(2)
    expect(chat.current.dispatch.mock.calls).toHaveLength(2)
  })

  it('ends with a cancel', async () => {
    const chat = await claudeChat()
    await chat.stopAgent()
    chat.failStarts(exitedOnStart)
    chat.setClock(RESET + 10_000)
    await chat.runUntil(RESET + 20_000, allRejected(chat))
    const cut = await chat.journal.reads.usageLimitCut()
    await chat.host.usageLimitContinue.cancel({
      sessionId: SESSION,
      turnItemId: cut!.turnItemId,
      resetsAt: RESET
    })
    await chat.runUntil(RESET + 5 * MINUTE, allRejected(chat))
    expect(await chat.sentAt()).toHaveLength(1)
    expect((await chat.published())?.state).toBe('cancelled')
  })
})

describe('a provider that still refuses after the reset it named', () => {
  it('backs off on that reset, not on the same clock time tomorrow, then gives up', async () => {
    const chat = await claudeChat()
    const answered = new Set([chat.current.dispatch.mock.calls[0]![0].clientMessageId])
    const answer = async () => {
      await eventually(async () =>
        expect(chat.current.dispatch.mock.calls).toHaveLength(1 + (await chat.continues()).length)
      )
      for (const [{ clientMessageId }] of chat.current.dispatch.mock.calls) {
        if (!answered.has(clientMessageId)) {
          answered.add(clientMessageId)
          await chat.refuse(clientMessageId)
        }
      }
    }
    chat.setClock(RESET + 10_000)
    await chat.runUntil(RESET + 20_000, answer)
    expect(await chat.sentAt()).toEqual([20_000])
    expect(await chat.journal.reads.usageLimitCut()).toMatchObject({ resetsAt: RESET })
    expect(await chat.published()).toMatchObject({
      state: 'scheduled',
      resetsAt: RESET,
      retryAt: RESET + 20_000 + MINUTE
    })

    await chat.runUntil(RESET + 30 * MINUTE, answer)
    expect(gaps(await chat.sentAt())).toEqual([1, 2, 4, 8].map((minutes) => minutes * MINUTE))
    expect((await chat.published())?.state).toBe('failed')
  })
})
