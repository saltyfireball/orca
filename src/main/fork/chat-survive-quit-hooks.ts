// The fork's hooks in structured-agent-session-host-lifetime.ts, behind one short import so that
// upstream file stays inside its line limit (SLRM-2138).
import { chatSurviveRecordsSettled } from './chat-survive/chat-survive-registry'
import { forkRelayGrantsSettled } from './chat-survive/relay-grants-wiring'
import { agentEventFeedSettled } from './agent-events/agent-event-feed'
import { agentEventLedgerSettled } from './agent-events/agent-event-ledger'

import { forkChatSurviveQuit as surviveQuit } from './chat-survive/chat-survive-detach'

/** SLRM-1394: true when the session's Claude chat was handed to its broker and carries on. */
export function forkChatSurviveQuit(
  sessionId: string,
  context: {
    sessions: { get(id: string): { child: Parameters<typeof surviveQuit>[1] } | undefined }
  }
): ReturnType<typeof surviveQuit> {
  return surviveQuit(sessionId, context.sessions.get(sessionId)?.child ?? null)
}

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
