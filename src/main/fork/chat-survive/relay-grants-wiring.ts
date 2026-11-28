// BAD-947: the tool relay's grants for this app, kept in the app's data folder while chat survive is on.
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { chatSurviveEnabled } from './chat-survive-spawn'
import { PersistedRelayGrants, RELAY_GRANTS_FILE, relayGrantFile } from './persisted-relay-grants'

export function forkRelayGrants(): PersistedRelayGrants {
  return new PersistedRelayGrants(
    relayGrantFile(() => join(getCanonicalUserDataPath(), RELAY_GRANTS_FILE), chatSurviveEnabled)
  )
}
