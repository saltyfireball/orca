// A chat whose last turn the Claude CLI stopped with its rate_limit line for a model's own limit,
// on the real chat host (the queued-message rig). Shared by the limit stop tests (BAD-1266, BAD-1439).
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { ClaudeUsageLimits } from '../../claude/structured/journal/claude-usage-limits'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { QueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'

export const LIMIT_LINE = "You've hit your Fable limit · resets Jan 19 at 6pm (America/New_York)"

export function limitStopJournal(rig: QueuedMessageTestRig, chat: string) {
  return rig.host.collaboratorsForTests().sessions.get(chat)!.journal
}

/** The turn the CLI's rate_limit assistant message ended, its row as the real parser words it. */
export async function fableLimitedTurn(rig: QueuedMessageTestRig, chat: string): Promise<void> {
  const row = new ClaudeUsageLimits().assistant(
    {
      type: 'assistant',
      error: 'rate_limit',
      parent_tool_use_id: null,
      message: { content: [{ type: 'text', text: LIMIT_LINE }] }
    },
    NOW
  )
  if (!row) {
    throw new Error('the limit line was not read as a usage limit')
  }
  const journal = limitStopJournal(rig, chat)
  const turn = { provider: 'orca' as const, clientMessageId: 'fable-limited' }
  await journal.appendItem(
    turn,
    {
      kind: 'turn',
      turnId: 'fable-limited',
      providerTurnId: 'fable-limited',
      state: 'completed',
      outcome: 'failure',
      startedAt: NOW,
      completedAt: NOW
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await journal.appendItem({ provider: 'orca', clientMessageId: 'fable-limited-row' }, row, {
    fence: 1,
    turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) }
  })
}
