// Fork BAD-2318 (FORK.md): a queued command (only /compact queues) that is next offers Interrupt & send,
// for the turn that runs as it is drawn.
import { isStructuredAgentSessionCommandTurnId } from '../agent-session/view/structured-agent-session-command-turn-identity'

/** A host that takes `interruptsTurnId` on `agentSession.queuedMessageSend`; an older one refuses it. */
export const FORK_QUEUED_COMMAND_INTERRUPT_RUNTIME_CAPABILITY =
  'fork.agent-session.queued-command-interrupt.v1' as const

/** The turn a queued command may stop; null while Orca's own command (a running /compact) runs. */
export function forkCommandInterruptTurnId(
  hostTakesIt: boolean,
  turnId: string | null | undefined
): string | null {
  return hostTakesIt && turnId && !isStructuredAgentSessionCommandTurnId(turnId) ? turnId : null
}
