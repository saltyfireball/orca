import type { HostAccountSignInPhase } from './agent-accounts/host-account-sign-in-types'
import type { OrcaCloudOrgSummary } from './orca-profiles/orca-profiles'
import {
  blackfishCloudServiceUrl,
  isForkCloudProvider,
  type ForkCloudProvider
} from './fork/stably-cloud'
import { unknownField } from './fork/unknown-field'

/** Where the host saves its sign-in; sign-in is refused unless it is sealed. */
export type OrcaAccountStorage =
  | { kind: 'os-keychain' }
  /** Sealed with a key kept on the host; `warning` is shown at sign-in and in status. */
  | { kind: 'host-key'; warning: string }
  | { kind: 'refused'; reason: string }

/** The host's one Orca account as it reports it to a client. */
export type OrcaAccountServerStatus = {
  state: 'signed-in' | 'signed-out' | 'reconnect-required' | 'unconfigured'
  userId?: string
  email?: string
  displayName?: string
  orgId?: string
  orgName?: string
  organizations?: OrcaCloudOrgSummary[]
  /** When Orca Cloud last confirmed the session (capability refresh), epoch ms. */
  lastConfirmedAt?: number
  /** Why the host signed out on its own, when it knows. */
  reason?: string
  storage: OrcaAccountStorage
  /** Fork (BAD-1944): the cloud provider this host signs in to and shares on; absent from an older host. */
  cloudProvider?: ForkCloudProvider
}

/** `switch-account` replaces a signed-in account; `sign-in` is refused while one is signed in. */
export type OrcaAccountSignInIntent = 'sign-in' | 'switch-account'

export type OrcaAccountMachinePlatform = 'macos' | 'linux' | 'windows'

/** Everything the client needs to build the authorize link; the verifier stays on the host. */
export type OrcaAccountAuthorizeRequest = {
  authorizeEndpoint: string
  /** The client refuses when this is not its own Orca Cloud, before spending the single-use code. */
  authorizeOrigin: string
  clientId: string
  scope: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
  state: string
  nonce: string
  localProfileId: string
  machineLabel: string
  machinePlatform: OrcaAccountMachinePlatform
  /** The page that shows a code to paste, for terminal and phone sign-ins. */
  hostedCodePageUrl: string
}

/** Approve in any browser: the person opens the link, checks the code matches, and approves;
 * the host learns of it from Orca Cloud, so nothing is copied back. */
export type OrcaAccountApprovalPrompt = {
  kind: 'approve-in-browser'
  verificationUrl: string
  /** Shown in the terminal and on the approval page, so the person can tell the two belong together. */
  userCode: string
  machineLabel: string
  expiresAt: number
}

// Why a fixed list: a paired computer sends this link and the phone opens it, so the phone can't take
// that computer's word for which site its Orca Cloud is.
// Why a prefix and not `new URL().origin`: React Native's URL reads parts with regexes, not a real
// parser. The computer always sends the normalized link, so its text starts with the origin and `/`.
// Keep in step with PRODUCTION_API_BASE_URL in profile-cloud-auth-config.ts if the sign-in host moves.
const ORCA_CLOUD_SIGN_IN_PAGE_PREFIXES: readonly string[] = ['https://login.onorca.dev/']

/** Fork (BAD-1895): the sign-in sites a client trusts besides upstream's. */
export type OrcaCloudSignInSites = {
  /** The provider the client follows; unset (a phone paired with computers on either) trusts both. */
  provider?: ForkCloudProvider
  /** Blackfish's sign-in service (https://login.<domain>), or null when the client knows no domain. */
  blackfishLoginUrl?: string | null
}

/** Fork (BAD-1895): the sites of `settings` (forkCloudProvider when saved, forkCloudDomain or the
 * build's domain), as the phone and the desktop read them. Never a Blackfish domain written here. */
export function orcaCloudSignInSites(settings: unknown): OrcaCloudSignInSites {
  const saved = unknownField(settings, 'forkCloudProvider')
  return {
    provider: isForkCloudProvider(saved) ? saved : undefined,
    blackfishLoginUrl: blackfishCloudServiceUrl(settings, 'login')
  }
}

function signInPagePrefixes(sites: OrcaCloudSignInSites): string[] {
  const { provider, blackfishLoginUrl } = sites
  return [
    ...(provider === undefined || provider === 'orca' ? ORCA_CLOUD_SIGN_IN_PAGE_PREFIXES : []),
    ...((provider === undefined || provider === 'blackfish') && blackfishLoginUrl
      ? [`${blackfishLoginUrl.replace(/\/+$/, '')}/`]
      : [])
  ]
}

/** Whether `url` has the same http(s) origin as `expectedUrl` (an origin or endpoint URL) with no userinfo. */
export function isOnOrcaCloudOrigin(url: string, expectedUrl: string): boolean {
  try {
    const actual = new URL(url)
    const expected = new URL(expectedUrl)
    return (
      (actual.protocol === 'https:' || actual.protocol === 'http:') &&
      actual.origin === expected.origin &&
      !actual.username &&
      !actual.password
    )
  } catch {
    return false
  }
}

/** Whether `url` is a page of Orca Cloud's own sign-in site (configured origin, or production by default;
 * fork: also Blackfish's, as `sites` says). */
export function isOrcaCloudSignInPage(
  url: string,
  configuredOrigin?: string | null,
  sites: OrcaCloudSignInSites = {}
): boolean {
  if (configuredOrigin) {
    return isOnOrcaCloudOrigin(url, configuredOrigin)
  }
  return signInPagePrefixes(sites).some((prefix) => url.startsWith(prefix))
}

export type OrcaAccountSignInPrompt = OrcaAccountAuthorizeRequest | OrcaAccountApprovalPrompt

export function isOrcaAccountApprovalPrompt(
  prompt: OrcaAccountSignInPrompt | undefined
): prompt is OrcaAccountApprovalPrompt {
  return prompt !== undefined && 'kind' in prompt && prompt.kind === 'approve-in-browser'
}

export type OrcaAccountSignInStatus = {
  flowId: string
  provider: OrcaAccountSignInIntent
  revision: number
  phase: HostAccountSignInPhase
  prompt?: OrcaAccountSignInPrompt
  error?: string
  /** A HOST_COPY code for `error`; a client that knows it shows its own words, else `error`. */
  errorCode?: string
  errorParams?: Record<string, string>
  account?: OrcaAccountServerStatus
}

export type OrcaAccountSignInFrom = 'desktop' | 'terminal' | 'phone'

/** Whether a host's sign-in belongs to the Orca Cloud this client signs in to. */
export function isSameOrcaCloudOrigin(
  request: Pick<OrcaAccountAuthorizeRequest, 'authorizeOrigin' | 'authorizeEndpoint'>,
  clientAuthorizeEndpoint: string
): boolean {
  try {
    const client = new URL(clientAuthorizeEndpoint).origin
    return (
      request.authorizeOrigin === client &&
      isOnOrcaCloudOrigin(request.authorizeEndpoint, clientAuthorizeEndpoint)
    )
  } catch {
    return false
  }
}

/** The client builds the link itself and never opens one a host sends. */
export function buildOrcaAccountAuthorizeUrl(
  request: OrcaAccountAuthorizeRequest,
  redirectUri: string,
  signInFrom: OrcaAccountSignInFrom
): string {
  const url = new URL(request.authorizeEndpoint)
  url.searchParams.set('client_id', request.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', request.scope)
  url.searchParams.set('nonce', request.nonce)
  url.searchParams.set('state', request.state)
  url.searchParams.set('code_challenge', request.codeChallenge)
  url.searchParams.set('code_challenge_method', request.codeChallengeMethod)
  url.searchParams.set('local_profile_id', request.localProfileId)
  url.searchParams.set('machine_label', request.machineLabel)
  url.searchParams.set('machine_platform', request.machinePlatform)
  url.searchParams.set('sign_in_from', signInFrom)
  return url.toString()
}
