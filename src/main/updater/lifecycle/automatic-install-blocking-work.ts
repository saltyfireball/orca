import { hasInProcessTerminalSessions } from '../../providers/pty/kill-all'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hasPlainSshTerminalSessions } from '../../ssh/plain-ssh-terminal/plain-ssh-terminal-sessions'
import { forkUpdateAsked } from '../../fork/chat-schedules/schedule-holds'
import { hasPendingOrchestrationRequests } from '../../runtime/orchestration/pending-orchestration-requests'

/** Whether an automatic restart would interrupt work owned by this process. */
export function hasAutomaticInstallBlockingWork(): boolean {
  // Fork (BAD-2314): times how long an automatic update has waited on a schedule.
  forkUpdateAsked(Date.now())
  return (
    hasPendingOrchestrationRequests() ||
    hasInProcessTerminalSessions() ||
    hasPlainSshTerminalSessions() ||
    (getStructuredAgentSessionHost()?.reads.agentsStoppedByQuit().length ?? 0) > 0
  )
}
