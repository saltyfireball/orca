// Fork (BAD-1895): the sign-in sites this phone opens when a paired computer asks it to approve a
// server sign-in. Upstream's always; Blackfish's https://login.<domain> when the phone's build names a
// domain (EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN). EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER, when set, keeps
// to one provider. Both come from the phone's own build, never from the computer that sends the link.
import { orcaCloudSignInSites } from '../../../../src/shared/orca-account-server-sign-in'

export const HOST_SIGN_IN_SITES = orcaCloudSignInSites({
  forkCloudProvider: process.env.EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER,
  forkCloudDomain: process.env.EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN
})
