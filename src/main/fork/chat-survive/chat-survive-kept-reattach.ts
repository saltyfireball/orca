// BAD-975: the attach's one question, whether its new child is the writer that ran before this app
// started: upstream's reattached relay agent, or an adopted chat-survive provider.
import { providerRelayReattached } from '../../provider-relay/app-provider-relays'
import { chatSurviveKeptWriter } from './chat-survive-kept-writer'

export function forkKeptWriterReattached(sessionId: string): boolean {
  return providerRelayReattached(sessionId) || chatSurviveKeptWriter(sessionId)
}
