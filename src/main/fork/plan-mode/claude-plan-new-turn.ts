// BAD-2317: a Claude message that asks for Plan never joins work that can still write (FORK.md).
import { claudeInPlan } from '../../claude/structured/permissions/claude-full-access-refusal'
import { claudeLeavingPlanOnApproval } from '../../claude/structured/permissions/claude-plan-approval-mode'
import { claudeStartedUnechoedSend } from '../../claude/structured/turns/claude-command-lifecycle'
import type { ClaudeSession } from '../../claude/structured/claude-structured-session-state'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

/** Claude takes a message's options only on a new turn, so one joining this work runs as it does. */
export function forkClaudeJoinsOutsidePlan(session: ClaudeSession): boolean {
  const joins =
    session.translator?.openTurnHasInputWork === true ||
    !!session.translator?.commandTurnId ||
    claudeStartedUnechoedSend(session) !== null
  return joins && (claudeLeavingPlanOnApproval(session) || !claudeInPlan(session))
}

export function forkClaudeSteeringInputs(
  sessions: ReadonlyMap<string, ClaudeSession>
): NonNullable<StructuredAgentSessionAdapter['captureMessageSteeringInputs']> {
  return ({ sessionId, fence, acquisitionGeneration }) => {
    const session = sessions.get(sessionId)
    return session?.fence === fence && session.acquisitionGeneration === acquisitionGeneration
      ? { kind: 'claude', joinsOutsidePlan: forkClaudeJoinsOutsidePlan(session) }
      : { kind: 'other' }
  }
}
