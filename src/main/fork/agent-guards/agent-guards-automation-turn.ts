// BAD-2219 (FORK.md "Spend caps for every agent"): the turn an automation's run works in, read from the
// chat's own records. Null unless that turn is the run's (its prompt started it), still runs, and no
// person wrote in it, so a guard never cuts a person's work. Keep electron out of this file.
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { resolveAutomationChatRunMessageId } from '../../automations/observation/automation-chat-run-message-id'
import { resolveChatAutomationRun } from '../../automations/observation/automation-chat-run-observation'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readChatJournalTailSettled } from '../chat-journal-tail'
import { personWroteIn } from './agent-guards-chat-calls'
import { agentGuardAutomationRun } from './agent-guards-scopes'
import type { AgentGuardAutomationTurn } from './agent-guards-types'

export async function liveAutomationTurn(
  id: string,
  automationId: string
): Promise<AgentGuardAutomationTurn | null> {
  const found = agentGuardAutomationRun(id, automationId)
  // A chat's own saved wait (BAD-1861) runs in that person's chat.
  if (!found || found.automation.forkWakeChat) {
    return null
  }
  const { run, automation } = found
  if (!run.chatSessionId) {
    return { runId: run.id, startedAt: run.dispatchedAt ?? run.launchedAt ?? run.createdAt }
  }
  const host = getStructuredAgentSessionHost()
  const messageId = resolveAutomationChatRunMessageId(
    host?.deps.store,
    run,
    Boolean(automation.bot)
  )
  if (!host || !messageId) {
    return null
  }
  const queued = await host.reads.queuedSendAnswer(id, messageId)
  // A queued prompt handed to the agent runs under another message id.
  const handed = queued && 'submission' in queued ? queued.submission.clientMessageId : messageId
  const snapshot = await host.reads.automationRun(id, messageId, [handed])
  const { submission, turnItem } = resolveChatAutomationRun(snapshot, messageId, '', queued)
  const turn = readAgentJournalTurn(turnItem?.body)
  if (!submission || !turnItem || turn?.state !== 'running') {
    return null
  }
  const startedAt = turn.startedAt ?? turnItem.observedAt
  const own = new Set(
    [
      turn.userItemId,
      submission.providerItemId,
      agentJournalSubmissionKey(submission.clientMessageId)
    ].filter((key) => key !== undefined && key !== null)
  )
  const { items } = await readChatJournalTailSettled(host, id)
  return personWroteIn(items, startedAt, own) ? null : { runId: run.id, startedAt }
}
