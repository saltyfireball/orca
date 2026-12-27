// Fork: stop the running turn of one native chat through its host's own cancel, the same path the
// chat's Stop button takes. Used by the Claude account move, chat stall's Interrupt and
// `orca agent stop` (BAD-1094).
import { structuredAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

/** The untargeted agentSession.cancel params the Stop button sends; null when the host holds no
 *  live conversation for the chat, so there is no turn to stop. */
export function forkChatStopParams(host: StructuredAgentSessionHost, sessionId: string) {
  const fence = host.deps.store.getConversation(sessionId)?.currentFence
  if (fence === undefined) {
    return null
  }
  return {
    envelope: {
      sessionId,
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: fence,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        method: 'agentSession.cancel',
        sessionId,
        fields: {}
      })
    }
  }
}

/** True when the host accepted the cancel; false for an unknown chat or a refused cancel. */
export async function forkStopChatTurn(
  host: StructuredAgentSessionHost,
  sessionId: string,
  callerKey: string
): Promise<boolean> {
  const params = forkChatStopParams(host, sessionId)
  if (!params) {
    return false
  }
  const result = await host.mutations.cancel({ callerKey }, params).catch(() => null)
  return result?.ok === true
}
