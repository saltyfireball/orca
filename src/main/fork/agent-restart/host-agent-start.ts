// The chat host's own agent start for an operation (the funnel the launch queue gates), handed here
// as each host is built (structured-agent-session-entry-delegates.ts, through Pause all's hook).
// Pause all wakes held worker launches with it (BAD-818); Restart agent starts the new agent (BAD-1508).
import type { StructuredAgentSessionAttachContext } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import {
  startStructuredAgentSessionAgentForOperation,
  type StructuredAgentSessionResumeOutcome
} from '../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'

type HostAgentStart = (sessionId: string) => Promise<StructuredAgentSessionResumeOutcome>

let start: HostAgentStart | null = null

export function setForkHostAgentStart(context: () => StructuredAgentSessionAttachContext): void {
  start = (sessionId) => startStructuredAgentSessionAgentForOperation(context(), sessionId)
}

/** Null until a chat host is built in this process. */
export function forkHostAgentStart(): HostAgentStart | null {
  return start
}
