// BAD-947: the tool relay's grants for this app, kept in the app's data folder while chat survive is on.
import { join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { chatSurviveEnabled } from './chat-survive-spawn'
import { PersistedRelayGrants, RELAY_GRANTS_FILE, relayGrantFile } from './persisted-relay-grants'
import type { BotToolRelay } from '../../bots/tool-relay/bot-tool-relay'

export { forkRelayGrantsSaved } from './persisted-relay-grants'

let current: PersistedRelayGrants | null = null

/** Gives a relay, before its first use, grants kept across an app run in the app's data folder
 *  while chat survive is on (the app's own relay; tests pass theirs). bot-tool-relay.ts sits at
 *  max-lines, so this replaces a constructor argument (BAD-1640). */
export function withForkRelayGrants(
  relay: BotToolRelay,
  grants?: PersistedRelayGrants
): BotToolRelay {
  current =
    grants ??
    new PersistedRelayGrants(
      relayGrantFile(() => join(getCanonicalUserDataPath(), RELAY_GRANTS_FILE), chatSurviveEnabled)
    )
  relay.kept.grants = current
  return relay
}

/** BAD-947: a failed listen is forgotten (`reset`) so the next use tries again; the error still
 *  reaches the caller. One line in bot-tool-relay.ts, which sits at max-lines. */
export function forkForgetOnFail(reset: () => void): (error: unknown) => never {
  return (error) => {
    reset()
    throw error
  }
}

/** BAD-1647: read the kept grants at start, once the chat survive setting is known. */
export function loadForkRelayGrants(): Promise<void> {
  return current?.preload() ?? Promise.resolve()
}

/** BAD-1647: the grants' last change is on disk; quit and a host MCP drop wait for it. */
export function forkRelayGrantsSettled(): Promise<void> {
  return current?.saved() ?? Promise.resolve()
}
