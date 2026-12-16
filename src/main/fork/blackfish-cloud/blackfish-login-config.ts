// Blackfish Cloud sign-in (BAD-1888, FORK.md "Blackfish Cloud sign-in Worker"): which sign-in service
// getOrcaCloudAuthConfig uses for the provider setting. Orca: upstream's, exactly as before (on only
// while forkStablyCloudEnabled is). Blackfish: https://login.<domain>, with upstream's client id, in
// every build. None, or Blackfish with no domain: not configured, so nothing is called.
import {
  BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE,
  FORK_STABLY_CLOUD_OFF_MESSAGE
} from '../../../shared/fork/stably-cloud'
import {
  currentForkCloudProvider,
  currentForkStablyCloudEnabled,
  forkCloudServiceUrl
} from '../stably-cloud/stably-cloud-source'

// BAD-1887: one message for Blackfish with no domain, whichever service stops.
export const BLACKFISH_SIGN_IN_NO_DOMAIN_MESSAGE = BLACKFISH_CLOUD_NOT_CONFIGURED_MESSAGE
export const BLACKFISH_CLIENT_ID = 'orca-desktop'

export type ForkSignInService =
  | { kind: 'upstream' }
  | { kind: 'off'; setupMessage: string }
  | {
      kind: 'blackfish'
      apiBaseUrl: string
      relayDirectorUrl: string | null
      clientId: string
    }

export function forkSignInService(): ForkSignInService {
  const provider = currentForkCloudProvider()
  if (provider === 'blackfish') {
    const apiBaseUrl = forkCloudServiceUrl('login')
    return apiBaseUrl
      ? {
          kind: 'blackfish',
          apiBaseUrl,
          relayDirectorUrl: forkCloudServiceUrl('relay'),
          clientId: BLACKFISH_CLIENT_ID
        }
      : { kind: 'off', setupMessage: BLACKFISH_SIGN_IN_NO_DOMAIN_MESSAGE }
  }
  if (provider === 'none' || !currentForkStablyCloudEnabled()) {
    return { kind: 'off', setupMessage: FORK_STABLY_CLOUD_OFF_MESSAGE }
  }
  return { kind: 'upstream' }
}
