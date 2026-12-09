// The fork's hooks in structured-agent-session-host-lifetime.ts, behind one short import so that
// upstream file stays inside its line limit (SLRM-2138).
import { chatSurviveRecordsSettled } from './chat-survive/chat-survive-registry'
import { forkRelayGrantsSettled } from './chat-survive/relay-grants-wiring'
import { agentEventFeedSettled } from './agent-events/agent-event-feed'
import { agentEventLedgerSettled } from './agent-events/agent-event-ledger'

export { forkChatSurviveQuit } from './chat-survive/chat-survive-detach'

/** Record writes and removals, and (BAD-1647) the relay grants' last change and the agent event
 *  feed's and ledger's writes, land before quit ends. */
export async function forkChatSurviveSettled(): Promise<void> {
  await Promise.all([
    chatSurviveRecordsSettled(),
    forkRelayGrantsSettled(),
    agentEventFeedSettled(),
    agentEventLedgerSettled()
  ])
}
