// Refused automatic continues (FORK.md, BAD-2021): which host continue of a usage-limit stop provably
// never reached the agent. The host's journal reads and every chat view look past such a send, so
// the stop stays open for the next try. Moved out of structured-agent-session-usage-limit-chain.ts.
import { readWholeAgentSessionFailureFact } from '../agent-session/failures/agent-session-failure'
import type { AgentJournalSubmission } from '../agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionReturnedToCard } from '../agent-session/requests/agent-session-queued-submission'

/** `<13-digit time>-<16 hex of the cut it answers><16 random hex>`, as the sweep writes its ids. */
const HOST_CONTINUE_ID = /^(\d{13})-[0-9a-f]{32}$/

type Send = Pick<AgentJournalSubmission, 'clientMessageId' | 'dispatchState'> &
  Partial<AgentJournalSubmission>

/** When the sweep sent a continue that never reached its agent; undefined for every other send. */
export function unsentUsageLimitContinueAt(send: Send): number | undefined {
  const sentAt = HOST_CONTINUE_ID.exec(send.clientMessageId)?.[1]
  if (
    !sentAt ||
    send.origin !== 'host' ||
    send.source ||
    agentJournalSubmissionReturnedToCard(send) ||
    send.dispatchState !== 'rejected' ||
    send.answeredInTurn ||
    send.handoverRecorded !== true ||
    send.handedOverAt !== undefined
  ) {
    return undefined
  }
  const failure = readWholeAgentSessionFailureFact(send.rejection)
  const refusal = failure?.refusal
  if (
    !failure ||
    failure.argumentProblem ||
    (refusal &&
      (refusal.code !== 'agent_session_operation_invalid' ||
        refusal.details?.reason !== 'attachFailed' ||
        refusal.details.agentInstallation ||
        refusal.details.codexInstallation ||
        refusal.details.argumentProblem))
  ) {
    return undefined
  }
  return failure.kind === 'hostRestarted' ||
    failure.kind === 'hostStopped' ||
    failure.kind === 'hostFault' ||
    failure.kind === 'restartFailed' ||
    failure.kind === 'startFailed' ||
    failure.kind === 'providerStartFailed' ||
    // The same exit on a host whose agent has its own Command, and a launch that never spawned one.
    failure.kind === 'agentCommandNotRunnable' ||
    failure.kind === 'launchPreparationFailed' ||
    (failure.kind === 'notDelivered' && (refusal || failure.neverReachedAgent))
    ? Number(sentAt)
    : undefined
}
