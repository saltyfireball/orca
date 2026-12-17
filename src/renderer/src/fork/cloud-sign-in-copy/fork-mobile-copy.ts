// The Mobile page, the pairing step and Relay's notices follow the cloud provider (BAD-1931, FORK.md
// "Sign-in prompts name the cloud provider"): with forkCloudProvider blackfish the relay is
// Blackfish Relay, the phone app is Blackfish Mobile and the account is a Blackfish sign-in, so
// these name Blackfish. With orca (or none) every word stays upstream's: the hook returns null and
// each component keeps its stock line.
import { useTranslate } from '@/i18n/use-translate'
import { useForkCloudProviderNow } from './fork-cloud-sign-in-copy'

export type ForkMobileCopy = {
  /** The Relay option's title on the pairing step ("Orca Relay"). */
  relayTitle: string
  relayBeta: string
  relayUnavailableInBuild: string
  /** MobileRelayMintFailureNotice's lines that name Orca. */
  relayRetryingTitle: string
  relayUnavailableTitle: string
  relayExpiredTitle: string
  relaySignInTitle: string
  relayNotEntitledTitle: string
  relayExpiredBody: string
  relaySignInBody: string
  relayRateLimitedBody: string
  /** The Mobile page and the app rail ("Orca Mobile"). */
  mobileName: string
  mobileClose: string
  introLead: string
  openAppAndScan: string
  /** The download step's line under its store QR (BAD-1935). */
  downloadLead: string
  pairingQrError: string
  pairedLead: string
  /** The phone mock's app title ("Orca") and its label. */
  phoneBrand: string
  phoneHomeLabel: string
}

/** The provider's words for the Mobile page and Relay pairing, or null to keep upstream's. */
export function useForkMobileCopy(): ForkMobileCopy | null {
  const t = useTranslate()
  const provider = useForkCloudProviderNow()
  if (provider !== 'blackfish') {
    return null
  }
  return {
    relayTitle: t('fork.mobile.relay.title', 'Blackfish Relay'),
    relayBeta: t('fork.mobile.relay.beta', 'Blackfish Relay is in beta.'),
    relayUnavailableInBuild: t(
      'fork.mobile.relay.unavailableInBuild',
      "Blackfish Relay isn't available in this build. Use LAN."
    ),
    relayRetryingTitle: t('fork.mobile.relay.retryingTitle', 'Retrying Blackfish Relay...'),
    relayUnavailableTitle: t(
      'fork.mobile.relay.unavailableTitle',
      "Blackfish Relay isn't available on this desktop."
    ),
    relayExpiredTitle: t('fork.mobile.relay.expiredTitle', 'Your Blackfish sign-in expired.'),
    relaySignInTitle: t(
      'fork.mobile.relay.signInTitle',
      'Blackfish Relay needs a Blackfish sign-in.'
    ),
    relayNotEntitledTitle: t(
      'fork.mobile.relay.notEntitledTitle',
      "Blackfish Relay isn't included with this Blackfish account."
    ),
    relayExpiredBody: t(
      'fork.mobile.relay.expiredBody',
      'Sign in to Blackfish again to use Blackfish Relay, or use LAN to pair over Tailscale or the same Wi-Fi.'
    ),
    relaySignInBody: t(
      'fork.mobile.relay.signInBody',
      'Sign in to Blackfish with GitHub to use Blackfish Relay, or use LAN to pair over Tailscale or the same Wi-Fi.'
    ),
    relayRateLimitedBody: t(
      'fork.mobile.relay.rateLimitedBody',
      'Blackfish Relay is busy. Wait a minute and retry, or use LAN to pair over Tailscale or the same Wi-Fi.'
    ),
    mobileName: t('fork.mobile.name', 'Blackfish Mobile'),
    mobileClose: t('fork.mobile.close', 'Close Blackfish Mobile'),
    introLead: t(
      'fork.mobile.introLead',
      "Control Blackfish from your phone. Check on agents, review changes, and kick off tasks while you're away from your desk."
    ),
    openAppAndScan: t(
      'fork.mobile.openAppAndScan',
      'Open Blackfish Mobile, tap <strong>Pair Desktop</strong>, and scan the code.'
    ),
    downloadLead: t(
      'fork.mobile.downloadLead',
      "Scan this download QR with your phone's camera. Already have Blackfish Mobile? Continue to step 2 for the pairing QR."
    ),
    pairingQrError: t(
      'fork.mobile.pairingQrError',
      "This pairing code couldn't be rendered as a QR code. Copy it into Blackfish Mobile instead."
    ),
    pairedLead: t(
      'fork.mobile.pairedLead',
      'Open Blackfish Mobile to pick up where you left off, or pair another device.'
    ),
    phoneBrand: t('fork.mobile.phoneBrand', 'Blackfish'),
    phoneHomeLabel: t('fork.mobile.phoneHomeLabel', 'Blackfish Mobile home screen')
  }
}
