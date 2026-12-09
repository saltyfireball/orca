// Fork (BAD-818, BAD-1508): each chat host, as it is built, hands its own agent start to
// host-agent-start.ts, where Pause all and Restart agent read it.
import type { StructuredAgentSessionAttachContext } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import { startStructuredAgentSessionAgentForOperation } from '../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'
import { setForkHostAgentStart } from './host-agent-start'

export function installForkHostAgentStart(
  context: () => StructuredAgentSessionAttachContext
): void {
  setForkHostAgentStart((sessionId) =>
    startStructuredAgentSessionAgentForOperation(context(), sessionId)
  )
}
