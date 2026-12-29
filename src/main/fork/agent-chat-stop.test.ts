// BAD-1094: `orca agent stop` is the chat's own Stop. The real fork.agent.stop handler runs the real
// agentSession.cancel handler on a real chat host (the queued-message rig), so a running turn is
// cancelled, its queued follow-up is held as after Stop, and an idle chat answers "not running".
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { FORK_AGENT_STOP_METHODS } from '../runtime/rpc/methods/fork/fork-agent-stop'

const CHAT = '7c2e9a14-5b3d-4f60-8e21-9a4d0b6c3f58'

let rig: QueuedMessageTestRig

function stop(id: string) {
  const [method] = FORK_AGENT_STOP_METHODS
  return method.handler({ id }, {
    runtime: { parts: { host: { openAgentSessionRecordStore: async () => rig.store } } }
  } as never)
}

async function providerTurn(id: string, state: 'running' | 'interrupted') {
  const journal = rig.host.collaboratorsForTests().sessions.get(CHAT)!.journal
  await journal.appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(id),
      ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
}

describe('orca agent stop (BAD-1094)', () => {
  beforeEach(async () => {
    rig = await createQueuedMessageTestRig({ sessionId: CHAT })
    setStructuredAgentSessionHost(rig.host)
  })
  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('stops a running turn as Stop does, holds its follow-up, and then answers not running', async () => {
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(working, 'running')
    const queued = await rig.send('then tidy the readme', 'queue-if-active').result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error(`expected a queued follow-up, got ${JSON.stringify(queued)}`)
    }

    expect(await stop(`orca_session_id:${CHAT}`)).toEqual({ stopped: true, sessionId: CHAT })
    expect(rig.cancelTurn).toHaveBeenCalledTimes(1)
    await providerTurn(working, 'interrupted')
    await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'stopped' }))
    expect(await rig.handoff(queued.value.queued.messageId)).toBeUndefined()

    expect(await stop(`orca_session_id:${CHAT}`)).toEqual({
      stopped: false,
      sessionId: CHAT,
      reason: 'not-running'
    })
    expect(rig.cancelTurn).toHaveBeenCalledTimes(1)
  })
})
