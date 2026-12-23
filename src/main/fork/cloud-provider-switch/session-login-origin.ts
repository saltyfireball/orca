// Fork (BAD-1972, FORK.md "A sign-in's tokens go only to the login that issued them"): a session
// remembers the sign-in service it came from, and its tokens are never sent to another one. A
// service built before a provider switch (the relay and connector keep the auth config they
// started with until the next launch) would otherwise send a Blackfish session to upstream Orca's
// login, whose 401 invalid_refresh_token for a token it never issued signed the person out minutes
// after every sign-in.
import type { OrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'

type StampedSession = { loginOrigin?: string }

/** The origin a session minted or refreshed through `config` is stamped with; none without a URL. */
export function sessionLoginOrigin(
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>
): string | undefined {
  try {
    return new URL(config.apiBaseUrl).origin
  } catch {
    return undefined
  }
}

/** That stamp as the option a new session is saved with. */
export const sessionLoginStamp = (
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>
): StampedSession => ({ loginOrigin: sessionLoginOrigin(config) })

/** True when the session came from another sign-in service than `config`'s. An unstamped session
 * (saved before this change) is taken as anyone's, as before. */
export function isSessionFromOtherLogin(
  session: StampedSession,
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>
): boolean {
  if (session.loginOrigin === undefined) {
    return false
  }
  const origin = sessionLoginOrigin(config)
  return origin !== undefined && session.loginOrigin !== origin
}

const warned = new Set<string>()

/** One line per pair of sign-in services, naming no token or account. */
export function warnSessionKeptFromOtherLogin(
  session: StampedSession,
  config: Pick<OrcaCloudAuthConfig, 'apiBaseUrl'>
): void {
  const key = `${session.loginOrigin}\0${sessionLoginOrigin(config)}`
  if (warned.has(key)) {
    return
  }
  warned.add(key)
  console.warn(
    '[orca-cloud] A service still set up for another sign-in service asked for this sign-in; it was not sent. Restart the app to move that service.'
  )
}
