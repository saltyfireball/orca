// BAD-2314: when Orca itself stops an agent (quit, update, idle stop), a line in the chat names the
// schedules that ended with it. A stop or close a person asked for in the chat writes none.
// BAD-2351: so does the automatic close of a bot chat. BAD-2360: kept-schedules.ts writes the same line
// for an agent that ended while Orca was closed.
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionLifetimeContext } from '../../native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime'
import type { StructuredAgentSessionStopEnding } from '../../native-chat/agent-session-wire/termination/structured-agent-session-host-stop-event'
import { describeForkSchedules, type ForkPendingSchedule } from './pending-schedule'

type Lost = { why: string; schedules: ForkPendingSchedule[] } | null

const IDLE = 'while the chat was idle'
const BOT_CHAT_CLOSED = 'when it closed this bot chat automatically'
const ORCA_STOPS = new Map<string, string>([
  ['idle-sweep', IDLE],
  ['idle-release', IDLE],
  ['fork-chat-stall', IDLE],
  ['fork-bot-chat-auto-close', BOT_CHAT_CLOSED],
  ['bot-chat-finished', BOT_CHAT_CLOSED]
])

function orcaStopWords(ending: StructuredAgentSessionStopEnding): string | null {
  if ('recorded' in ending || ending.quit === 'move') {
    return null
  }
  if (ending.quit) {
    return 'when it closed or restarted'
  }
  return (ending.evictedBy && ORCA_STOPS.get(ending.evictedBy)) || null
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

export async function appendLostScheduleLine(
  journal: Pick<StructuredAgentSessionHostSession['journal'], 'appendItem'>,
  line: {
    sessionId: string
    /** The ended agent's own fence: one line for each agent. */
    agentFence: number
    fence: number
    ended: string
    schedules: readonly ForkPendingSchedule[]
  }
): Promise<void> {
  await journal.appendItem(
    {
      provider: 'orca',
      clientMessageId: `fork-schedule-ended:${line.sessionId}:${line.agentFence}`
    },
    {
      kind: 'status',
      tone: 'warning',
      text: `${line.ended}, which ended what it had scheduled: ${describeForkSchedules(line.schedules)}. It does not fire while the agent is stopped. An Orca automation runs on a schedule without it.`
    },
    { fence: line.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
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
    await appendLostScheduleLine(session.journal, {
      sessionId,
      agentFence: child.fence,
      fence: Math.max(
        child.fence,
        context.deps.store.getConversation(sessionId)?.currentFence ?? child.fence
      ),
      ended: `Orca stopped this chat's agent ${lost.why}`,
      schedules: lost.schedules
    })
  } catch (error) {
    context.deps.logger.warn('noting a schedule that ended with its agent failed', {
      scope: 'fork-schedule-ended',
      sessionId,
      error
    })
  }
}
