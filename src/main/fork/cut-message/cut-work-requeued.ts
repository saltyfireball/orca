import type { AgentSessionResumeWork } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { agentJournalSubmissionReturnedToCard } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { AgentSessionJournalReads } from '../../native-chat/agent-session-journal/journal-reads'

/** The cut message is back in the queue, so telling the agent to carry on with it says it twice. */
export async function forkCutWorkRequeued(
  reads: Pick<AgentSessionJournalReads, 'submission'>,
  work: AgentSessionResumeWork
): Promise<boolean> {
  const sent = work.kind === 'submission' ? await reads.submission(work.id) : undefined
  return sent !== undefined && agentJournalSubmissionReturnedToCard(sent)
}
