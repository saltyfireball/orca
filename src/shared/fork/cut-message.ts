import type { AgentSessionQueuedMessage } from '../agent-session/requests/agent-session-queued-message-wire'

/** Orca stopped before the agent confirmed this message, so only a person sends it again (BAD-2311). */
export const forkCardNotConfirmed = (
  card: Pick<AgentSessionQueuedMessage, 'state' | 'returnedRejection'>
): boolean => card.state === 'returned' && card.returnedRejection?.kind === 'unconfirmed'
