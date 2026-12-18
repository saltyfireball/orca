// Sign-in prompts follow the cloud provider (BAD-1907, FORK.md "Sign-in prompts name the cloud
// provider"): with forkCloudProvider blackfish the account sign-in is Blackfish Cloud's GitHub
// sign-in, so a prompt names Blackfish, and never asks to sign in "again" as the account a saved
// link names (after a provider switch that is the old Orca account, whose session ending is
// expected). With orca (or none, where no prompt shows) the stock wording stays.
import { forkCloudProvider, type ForkCloudProvider } from '../../../../shared/fork/stably-cloud'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { forkCloudName } from '../host-cloud/fork-host-cloud-link'

/** The cloud provider the saved settings choose now (the build default before they load). */
export function useForkCloudProviderNow(): ForkCloudProvider {
  return useAppStoreKey('settings', (settings) => forkCloudProvider(settings))
}

/**
 * The label of an account sign-in button for the provider now, naming the cloud it signs in to
 * (BAD-1956): "Sign in to Blackfish Cloud" or "Sign in to Orca Cloud" (for a first sign-in and a
 * reconnect alike), or null with none to keep the stock label.
 */
export function useForkCloudSignInLabel(): string | null {
  const t = useTranslate()
  const provider = useForkCloudProviderNow()
  return provider === 'none'
    ? null
    : t('fork.cloudSignIn.labelNamed', 'Sign in to {{cloud}}', { cloud: forkCloudName(provider) })
}

/** The signed-out card's words where they name the provider; stock words for the rest. */
export type ForkSignInCardCopy = {
  heading: string
  body: string
  button: string
  relayTitle: string
  relayDescription: string
  artifactsDescription: string
}

/**
 * The signed-out card's words for the provider now: with blackfish a plain prompt to sign in to
 * Blackfish with GitHub (no "You've been signed out", no saved account's email); null keeps the
 * stock card (orca). With none the card does not show (sign-in reads as not configured).
 */
export function useForkSignInCardCopy(): ForkSignInCardCopy | null {
  const t = useTranslate()
  const provider = useForkCloudProviderNow()
  if (provider !== 'blackfish') {
    return null
  }
  return {
    heading: t('fork.cloudSignIn.card.headingNamed', 'Sign in to {{cloud}}', {
      cloud: forkCloudName('blackfish')
    }),
    body: t(
      'fork.cloudSignIn.card.body',
      'Sign in to Blackfish with your GitHub account to use Artifact sharing, Blackfish Relay, and skill sharing.'
    ),
    button: t('fork.cloudSignIn.card.button', 'Sign in to Blackfish with GitHub'),
    relayTitle: t('fork.cloudSignIn.card.relayTitle', 'Blackfish Relay'),
    relayDescription: t(
      'fork.cloudSignIn.card.relayDescription',
      'Connect your phone to this desktop across cellular or any Wi-Fi.'
    ),
    artifactsDescription: t(
      'fork.cloudSignIn.card.artifactsDescription',
      'Publish HTML and Markdown files and manage every shared link from Blackfish.'
    )
  }
}

/**
 * Settings > Mobile's Relay sign-in panel line for the provider now (BAD-1909): with blackfish it
 * signs this desktop in to Blackfish with GitHub and routes the phone through Blackfish Relay; null
 * keeps the stock line (orca). With none the Relay option reads as unavailable and the panel does
 * not show.
 */
export function useForkRelaySignInDetail(): string | null {
  const t = useTranslate()
  const provider = useForkCloudProviderNow()
  return provider === 'blackfish'
    ? t(
        'fork.cloudSignIn.relayPanel.detail',
        'Signs this desktop in to Blackfish with GitHub and routes the phone through Blackfish Relay. LAN does not need an account.'
      )
    : null
}
