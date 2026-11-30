// BAD-1140 proof: the real agentSession.conversationCommand handler refuses a slash command into a
// room member session, as structured send refuses text there, while Orca's own boundary compaction
// (the live host port) still compacts that session. Real: the chat host (the queued-message rig);
// faked: only the agent adapter under it.
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionConversationCommandFields } from '../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { hostTestOperationId } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../../runtime/rpc/methods/structured-sessions/structured-agent-session'
import { liveBoundaryCompactionHost } from '../boundary-compaction/boundary-compaction-host'

const MEMBER = 'bot-group-member-7d3f1c2a-90b4-4e6f-a812-5c0e9b3d4f61'
const CHAT = '5e1b7a90-3c2d-4f8e-9a61-0d4c2b8e7f13'

let rig: QueuedMessageTestRig | null = null
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = null
})

async function hostFor(sessionId: string) {
  rig = await createQueuedMessageTestRig({ sessionId })
  setStructuredAgentSessionHost(rig.host)
  return rig
}

function command(r: QueuedMessageTestRig, sessionId: string) {
  const method = STRUCTURED_AGENT_SESSION_METHODS.find(
    (m) => m.name === 'agentSession.conversationCommand'
  )!
  const params = {
    command: 'compact' as const,
    envelope: r.envelope(
      agentSessionConversationCommandFields('compact'),
      'agentSession.conversationCommand',
      hostTestOperationId(),
      sessionId
    )
  }
  return method.handler(
    params as never,
    {
      runtime: { ensureStructuredAgentSessionHost: async () => undefined }
    } as never
  )
}

describe('slash commands into room member sessions (BAD-1140)', () => {
  it('refuses a command over the RPC and still runs boundary compaction there', async () => {
    const r = await hostFor(MEMBER)
    await expect(command(r, MEMBER)).rejects.toThrow("A group room's sessions take no commands")
    expect(r.compact).not.toHaveBeenCalled()

    const outcome = await liveBoundaryCompactionHost(() => r.host).compact(
      MEMBER,
      1,
      hostTestOperationId()
    )
    expect(outcome).not.toBe('refused')
    expect(r.compact).toHaveBeenCalledTimes(1)
  })

  it('takes the command into any other chat', async () => {
    const r = await hostFor(CHAT)
    expect(await command(r, CHAT)).toMatchObject({ ok: true })
    expect(r.compact).toHaveBeenCalledTimes(1)
  })
})
