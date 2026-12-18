// Cloud errors follow the cloud provider (BAD-1909, FORK.md "Sign-in prompts name the cloud
// provider"): with forkCloudProvider blackfish a bot setup's signed-out error and a refused share
// name Blackfish, not Orca Cloud; with orca (or none, where cloud setups do not run) the stock
// wording stays. These are read outside React (copy functions), so the provider is read once from
// the store at the moment the error is shown.
import { translate } from '@/i18n/i18n'
import { forkCloudProvider } from '../../../../shared/fork/stably-cloud'
import { useAppStore } from '@/store/index'
import { forkCloudName } from '../host-cloud/fork-host-cloud-link'

function blackfishNow(): boolean {
  return forkCloudProvider(useAppStore.getState().settings) === 'blackfish'
}

/**
 * A bot setup's signed-out error for `service` (Slack, Discord, Linear, GitHub, Telegram): "Sign in
 * to Blackfish to connect Slack." with blackfish, or null to keep the stock line.
 */
export function forkConnectorSignedOutError(service: string): string | null {
  return blackfishNow()
    ? translate(
        'fork.cloudSignIn.connectorSignedOut',
        'Sign in to Blackfish to connect {{service}}.',
        { service }
      )
    : null
}

/**
 * A Connectors sign-in ask for `service` naming the cloud it signs in to (BAD-1956): "Slack connects
 * through Blackfish Cloud. Sign in to Blackfish Cloud to continue." (or Orca Cloud's); null with none.
 */
export function forkConnectorSignInReason(service: string): string | null {
  const provider = forkCloudProvider(useAppStore.getState().settings)
  if (provider === 'none') {
    return null
  }
  return translate(
    'fork.cloudSignIn.connectorReason',
    '{{service}} connects through {{cloud}}. Sign in to {{cloud}} to continue.',
    { service, cloud: forkCloudName(provider) }
  )
}

/** The share errors that name the cloud. */
export type ForkShareCloudError = 'signIn' | 'unavailable' | 'avatarRefused' | 'unreachable'

/**
 * A refused share's line with blackfish: sign-in (first or again, as after a provider switch the
 * saved link is the old account) asks to sign in to Blackfish, the rest name Blackfish Cloud. Null
 * keeps the stock line.
 */
export function forkShareCloudError(kind: ForkShareCloudError): string | null {
  if (!blackfishNow()) {
    return null
  }
  switch (kind) {
    case 'signIn':
      return translate('fork.cloudSignIn.share.signIn', 'Sign in to Blackfish to share.')
    case 'unavailable':
      return translate(
        'fork.cloudSignIn.share.unavailable',
        "Blackfish Cloud doesn't accept bot shares yet."
      )
    case 'avatarRefused':
      return translate(
        'fork.cloudSignIn.share.avatarRefused',
        "Blackfish Cloud refused the bot's picture. Pick another picture, then try again."
      )
    case 'unreachable':
      return translate(
        'fork.cloudSignIn.share.unreachable',
        "Couldn't reach Blackfish Cloud. Check your connection and try again."
      )
  }
}
