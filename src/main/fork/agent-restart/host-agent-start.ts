// The chat host's own agent start for an operation (the funnel the launch queue gates), handed here
// as each host is built (host-agent-start-install.ts, called from structured-agent-session-entry-delegates.ts).
// Pause all wakes held worker launches with it (BAD-818); Restart agent starts the new agent (BAD-1508).
// It imports no chat-host code, so the launch queue can read it without an import cycle (BAD-1642).
import type { StructuredAgentSessionResumeOutcome } from '../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'

type HostAgentStart = (sessionId: string) => Promise<StructuredAgentSessionResumeOutcome>

let start: HostAgentStart | null = null

export function setForkHostAgentStart(next: HostAgentStart): void {
  start = next
}

/** Null until a chat host is built in this process. */
export function forkHostAgentStart(): HostAgentStart | null {
  return start
}
