// Settings > Mobile's pane for pairing a phone to another host follows the cloud provider too
// (BAD-1935, after BAD-1931): with forkCloudProvider blackfish the other host runs Blackfish and
// signs in to a Blackfish account, so its lines name Blackfish and Blackfish Relay. With orca (or
// none) the hook returns null and RemoteMobilePairingPane keeps upstream's words.
import { useTranslate } from '@/i18n/use-translate'
import { useForkCloudProviderNow } from './fork-cloud-sign-in-copy'

export type ForkRemoteMobileCopy = {
  relayTitle: string
  updateRequired: string
  relayDescription: string
  relaySignedOutTitle: string
  signInHost: string
  relayNotEntitled: string
  relayOnlyNote: string
}

/** The remote-host pane's lines for this provider, each naming `host`, or null to keep upstream's. */
export function useForkRemoteMobileCopy(host: string): ForkRemoteMobileCopy | null {
  const t = useTranslate()
  const provider = useForkCloudProviderNow()
  if (provider !== 'blackfish') {
    return null
  }
  const h = { host }
  return {
    relayTitle: t('fork.mobile.relay.title', 'Blackfish Relay'),
    updateRequired: t(
      'fork.mobile.remote.updateRequired',
      'Update Blackfish on {{host}} to pair a phone from here.',
      h
    ),
    relayDescription: t(
      'fork.mobile.remote.relayDescription',
      "Phone can be on cellular or any Wi-Fi. Uses {{host}}'s Blackfish account.",
      h
    ),
    relaySignedOutTitle: t(
      'fork.mobile.remote.relaySignedOutTitle',
      '{{host}} needs to sign in to Blackfish for Relay.',
      h
    ),
    signInHost: t('fork.mobile.remote.signInHost', 'Sign {{host}} in to Blackfish', h),
    relayNotEntitled: t(
      'fork.mobile.remote.relayNotEntitled',
      "Blackfish Relay isn't included with the Blackfish account {{host}} is signed in to.",
      h
    ),
    relayOnlyNote: t(
      'fork.mobile.remote.relayOnlyNote',
      'Relay only: {{host}} only listens on itself, so your phone connects through Blackfish Relay.',
      h
    )
  }
}
