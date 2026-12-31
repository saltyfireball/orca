// BAD-2314: when Orca itself stops an agent (quit, update, idle stop), a line in the chat names the
// schedules that ended with it. A stop or close a person asked for in the chat writes none.
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionLifetimeContext } from '../../native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime'
import type { StructuredAgentSessionStopEnding } from '../../native-chat/agent-session-wire/termination/structured-agent-session-host-stop-event'
import { describeForkSchedules, type ForkPendingSchedule } from './pending-schedule'

type Lost = { why: string; schedules: ForkPendingSchedule[] } | null

const IDLE_STOPS = new Set<string>(['idle-sweep', 'idle-release', 'fork-chat-stall'])

function orcaStopWords(ending: StructuredAgentSessionStopEnding): string | null {
  if ('recorded' in ending || ending.quit === 'move') {
    return null
  }
  if (ending.quit) {
    return 'when it closed or restarted'
  }
  return ending.evictedBy && IDLE_STOPS.has(ending.evictedBy) ? 'while the chat was idle' : null
}

export function forkSchedulesLostBy(
  context: Pick<StructuredAgentSessionLifetimeContext, 'deps' | 'now'>,
  sessionId: string,
  ending: StructuredAgentSessionStopEnding
): Lost {
  const why = orcaStopWords(ending)
  const schedules = why
    ? (context.deps.adapter.pendingSchedules?.(sessionId, context.now()) ?? [])
    : []
  return why && schedules.length ? { why, schedules } : null
}

export async function forkNoteLostSchedules(
  context: Pick<StructuredAgentSessionLifetimeContext, 'deps'>,
  sessionId: string,
  session: Pick<StructuredAgentSessionHostSession, 'journal'>,
  child: Pick<StructuredAgentSessionProviderChild, 'fence'>,
  lost: Lost
): Promise<void> {
  if (!lost) {
    return
  }
  try {
    await session.journal.appendItem(
      { provider: 'orca', clientMessageId: `fork-schedule-ended:${sessionId}:${child.fence}` },
      {
        kind: 'status',
        tone: 'warning',
        text: `Orca stopped this chat's agent ${lost.why}, which ended what it had scheduled: ${describeForkSchedules(lost.schedules)}. It does not fire while the agent is stopped. An Orca automation runs on a schedule without it.`
      },
      {
        fence: Math.max(
          child.fence,
          context.deps.store.getConversation(sessionId)?.currentFence ?? child.fence
        ),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  } catch (error) {
    context.deps.logger.warn('noting a schedule that ended with its agent failed', {
      scope: 'fork-schedule-ended',
      sessionId,
      error
    })
  }
}
