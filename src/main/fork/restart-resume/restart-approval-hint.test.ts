// BAD-2320: the text that continues a chat after a restart says an open approval was not answered,
// and never to retry what the person declined. The real host, journal and recovery capsule.
import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalApprovalItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'

const DECLINED = 'Do not retry an action the user declined.'
const UNANSWERED = 'An approval you asked for was still open when Orca stopped'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const identity = (
  agent: 'claude' | 'codex',
  id: string,
  ordinal: number
): AgentJournalItemIdentity =>
  agent === 'claude'
    ? { provider: 'claude', sessionId: THREAD, uuid: id }
    : { provider: 'codex', threadId: THREAD, turnId: 'cut', ordinal }

const approval = (declined: boolean): AgentJournalApprovalItem => ({
  kind: 'approval',
  title: 'Run rm -rf build?',
  detail: null,
  options: [
    { id: 'once', label: 'Allow', intent: 'allow_once' },
    { id: 'no', label: 'Deny', intent: 'reject_once' }
  ],
  resolution: declined
    ? { state: 'resolved', selectedOptionId: 'no', resolvedBy: 'client-1', resolvedAt: NOW }
    : { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
})

/** Cuts a turn with that approval, starts again and returns what the agent was sent to carry on. */
async function continued(agent: 'claude' | 'codex', end: 'quit' | 'crash', declined: boolean) {
  const current = await createQueuedMessageTestRig({
    ...(agent === 'claude' ? { agent } : {}),
    restartable: true,
    recoveryCapsule: true,
    probeOwner: async () => ({ outcome: 'exit-observed' })
  })
  rig = current
  const sent = await current.workingSend()
  await current.settleAccepted(sent, 'cut')
  const turn = identity(agent, 'cut', 1)
  const events = current.providerEvents()
  events.appendItem(
    turn,
    { kind: 'turn', turnId: 'cut', state: 'running', startedAt: NOW },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  events.appendItem(identity(agent, 'ask', 2), approval(declined), {
    turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) }
  })
  await current.host.flushStreamedEvents(SESSION)
  await current.store.setSessionTabVisibility(SESSION, true)
  if (end === 'quit') {
    const { restartResume } = current.host
    restartResume.beginTeardown('quit')
    await restartResume.captureBeforeStop(SESSION)
    restartResume.confirmStopped(SESSION)
    await restartResume.recordMarkers()
  }
  await current.crashRestartHostFromDisk()
  if (end === 'crash') {
    expect(
      await current.host.restartResume.adoptCrashCuts(
        [{ sessionId: SESSION, crashedRuntime: 'dead-run' }],
        0
      )
    ).toBe(1)
  }
  const before = current.dispatch.mock.calls.length
  const continuing = current.host.restartResume.continueAfterRestart([SESSION], 'client-1')
  await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThan(before))
  const { body, clientMessageId } = current.dispatch.mock.calls.at(-1)![0]
  await current.settleAccepted(clientMessageId, 'continued')
  await continuing
  return body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
}

it.each([
  ['claude', 'quit'],
  ['claude', 'crash'],
  ['codex', 'quit'],
  ['codex', 'crash']
] as const)('tells %s after a %s that its open approval was not answered', async (agent, end) => {
  const text = await continued(agent, end, false)
  expect(text).toContain(UNANSWERED)
  expect(text).toContain(DECLINED)
})

it('says only not to retry when the person had declined the action', async () => {
  const text = await continued('claude', 'crash', true)
  expect(text).toContain(DECLINED)
  expect(text).not.toContain(UNANSWERED)
})
