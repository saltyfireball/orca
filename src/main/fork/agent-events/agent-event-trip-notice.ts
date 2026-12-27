// BAD-1126 (FORK.md "Agent event feed"): Orca's notice to an automation's bot that an agent-event
// limit tripped, as status mail into the chat that takes its mail (its Home Chat by default).
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { Automation } from '../../../shared/automations/automation-definition'
import { automationLabelName } from '../../../shared/fork/automation-maker'
import type { AgentEventTripKind } from './agent-event-ledger'
import { AGENT_EVENT_REFUSAL_WORDS } from './agent-event-limits'

export const AGENT_EVENT_NOTICE_SENDER = 'orca:automations'

/** What a person does to lift a tripped limit. */
const TRIP_LIFT: Record<AgentEventTripKind, string> = {
  streak:
    "A person resets it by running the automation once from the Orca window or the phone (Run now); an agent's CLI run, a schedule tick or any event, the owner's included, does not reset it.",
  host: 'It lifts by itself as the last hour of agent-event runs ages out; nothing needs resetting. Fewer or narrower agent.* rules keep it from tripping again.'
}

/** The notice for a trip: which automation, which limit, and how it lifts. */
export function agentEventTripNotice(
  automation: Pick<Automation, 'id' | 'name'>,
  kind: AgentEventTripKind
): { subject: string; body: string } {
  // Quoted by the shared label rule (BAD-1112): no quote mark in the name can close it.
  const name = automationLabelName(automation.name, true)
  return {
    subject: `Automation ${name} stopped starting on agent events`,
    body: [
      `Orca refused an agent-event run of your automation ${name} (${automation.id}): it is over ${AGENT_EVENT_REFUSAL_WORDS[kind]}.`,
      'Its agent.* starts are refused, counted and logged until the limit lifts; its schedule and other triggers still run.',
      TRIP_LIFT[kind],
      'This is sent once per trip.'
    ].join('\n')
  }
}

export type AgentEventNoticeTarget = {
  db: OrchestrationDb
  /** The session that takes the bot's mail now; null when the bot is gone. */
  sessionOf: (botId: string) => Promise<string | null>
  notify: (to: string, type: 'status') => void
}

export async function mailAgentEventNotice(
  target: AgentEventNoticeTarget,
  botId: string,
  notice: { subject: string; body: string }
): Promise<void> {
  const sessionId = await target.sessionOf(botId)
  if (!sessionId) {
    return
  }
  const to = `orca_session_id:${sessionId}`
  target.db.messages.insertMessage({
    from: AGENT_EVENT_NOTICE_SENDER,
    to,
    type: 'status',
    subject: notice.subject,
    body: notice.body
  })
  try {
    target.notify(to, 'status')
  } catch {
    // The mail is stored: the chat's next check finds it.
  }
}
