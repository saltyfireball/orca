// BAD-975: a chat whose provider is held for adoption across a quit, then adopted, is the same
// writer: the restarted host's open and attach leave its running tool call alone, so the result the
// provider reports after the restart lands on it. Without a claim the same restart ends it failed.
import { EventEmitter } from 'node:events'
import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { ChatSurviveConnection } from './chat-survive-client'
import { holdChatSurviveClaim, takeChatSurviveClaim } from './chat-survive-claims'
import {
  chatSurviveKeptWriter,
  noteChatSurviveAdopted,
  resetChatSurviveKeptWriterForTests
} from './chat-survive-kept-writer'

const TURN: AgentJournalItemIdentity = {
  provider: 'codex',
  threadId: THREAD,
  turnId: 'long-build',
  ordinal: 1
}
const TOOL: AgentJournalItemIdentity = { ...TURN, ordinal: 2 }
const IN_TURN = { kind: 'turn' as const, turnItemId: agentJournalItemKey(TURN) }
const RUNNING_TOOL = {
  kind: 'tool-call' as const,
  name: 'Bash',
  input: { command: 'make fixture-build' },
  callId: 'call-fixture-1',
  state: 'running' as const
}

let rig: QueuedMessageTestRig | null = null

afterEach(async () => {
  takeChatSurviveClaim(SESSION)
  resetChatSurviveKeptWriterForTests()
  await rig?.dispose()
  rig = null
})

/** What recovery holds once it claimed the chat's broker: a connection to a provider still running. */
function holdClaim(): void {
  const forever = new Promise<never>(() => {})
  const connection = {
    ended: forever,
    exited: forever,
    stop: () => {},
    release: () => {}
  } as unknown as ChatSurviveConnection
  holdChatSurviveClaim({
    connection,
    record: {
      v: 1,
      sessionId: SESSION,
      brokerPid: 4242,
      socketPath: '/nonexistent/fixture.sock',
      token: 'fixture-token'
    },
    recordPath: '/nonexistent/fixture-record.json',
    mark: { out: 0, err: 0, seen: 0, delivered: 0, pending: [] },
    fence: 2
  })
}

async function toolState(current: QueuedMessageTestRig) {
  const journal = current.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  return journal?.reads.itemBody(agentJournalItemKey(TOOL))
}

/** A turn running a long tool call, then a quit that keeps nothing in memory. */
async function quitDuringLongToolCall(): Promise<QueuedMessageTestRig> {
  const current = await createQueuedMessageTestRig({ restartable: true })
  rig = current
  await current.workingSend()
  const events = current.providerEvents()
  events.appendItem(
    TURN,
    { kind: 'turn', turnId: 'long-build', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  events.appendItem(TOOL, RUNNING_TOOL, { turnScope: IN_TURN })
  await current.host.flushStreamedEvents(SESSION)
  await current.crashRestartHostFromDisk()
  return current
}

/** The chat's next start, as the restarted app runs it for an adopted broker. */
async function reattach(current: QueuedMessageTestRig): Promise<void> {
  const { result } = current.send('after the restart', 'queue-if-active', {
    fence: current.store.getConversation(SESSION)?.currentFence
  })
  await result
  const session = () => current.host.collaboratorsForTests().sessions.get(SESSION)
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))
}

it('an adopted provider keeps its running tool call across the restart, and its result lands', async () => {
  const current = await quitDuringLongToolCall()
  holdClaim()
  // The restarted app opens the chat while recovery holds its broker.
  expect(await current.host.history({ sessionId: SESSION, direction: 'tail' })).toMatchObject({
    ok: true
  })
  expect(await toolState(current)).toMatchObject({ state: 'running' })
  // The chat's start takes the claim: the spawn hook hands back the broker's provider.
  const adopted = new EventEmitter()
  takeChatSurviveClaim(SESSION)
  noteChatSurviveAdopted(SESSION, adopted)
  expect(chatSurviveKeptWriter(SESSION)).toBe(true)
  await reattach(current)
  expect(await toolState(current)).toMatchObject({ state: 'running' })
  // The provider finishes the call it ran through the restart.
  const output = { head: 'build ok', byteLength: 8, digest: 'fixture-digest', truncated: false }
  current
    .providerEvents()
    .appendItem(TOOL, { ...RUNNING_TOOL, state: 'completed', output }, { turnScope: IN_TURN })
  await current.host.flushStreamedEvents(SESSION)
  expect(await toolState(current)).toMatchObject({
    state: 'completed',
    output: { head: 'build ok' }
  })
  adopted.emit('exit', 0, null)
  expect(chatSurviveKeptWriter(SESSION)).toBe(false)
})

it('without an adoption the same restart ends the running tool call failed', async () => {
  const current = await quitDuringLongToolCall()
  expect(await current.host.history({ sessionId: SESSION, direction: 'tail' })).toMatchObject({
    ok: true
  })
  await reattach(current)
  expect(await toolState(current)).toMatchObject({ state: 'failed' })
})
