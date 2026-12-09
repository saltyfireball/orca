// BAD-947: the tool relay's grants for this app, kept in the app's data folder while chat survive is on.
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { chatSurviveEnabled } from './chat-survive-spawn'
import { PersistedRelayGrants, RELAY_GRANTS_FILE, relayGrantFile } from './persisted-relay-grants'
import type { BotToolRelay } from '../../bots/tool-relay/bot-tool-relay'

/** Gives a relay, before its first use, grants kept across an app run in the app's data folder
 *  while chat survive is on (the app's own relay; tests pass theirs). bot-tool-relay.ts sits at
 *  max-lines, so this replaces a constructor argument (BAD-1640). */
export function withForkRelayGrants(
  relay: BotToolRelay,
  grants?: PersistedRelayGrants
): BotToolRelay {
  relay.kept.grants =
    grants ??
    new PersistedRelayGrants(
      relayGrantFile(() => join(getCanonicalUserDataPath(), RELAY_GRANTS_FILE), chatSurviveEnabled)
    )
  return relay
}
