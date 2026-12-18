// Settings > Account and cloud's first row (BAD-1956): which cloud this computer signs in to.
// Blackfish Cloud and Orca Cloud speak the same protocol; switching signs in again there.
import React from 'react'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { forkCloudDomain, forkCloudProvider } from '../../../../shared/fork/stably-cloud'
import { ForkCloudProviderControl } from '../stably-cloud/ForkStablyCloudSetting'
import { switchForkSignInCloud } from '../cloud-sign-in-copy/ForkCloudSwitchLink'
import { forkCloudProviderRowLabel } from './cloud-account-search-entry'
import { ForkCloudInvites } from '../stably-cloud/ForkCloudInvites'

export function ForkCloudProviderRow(): React.JSX.Element {
  const t = useTranslate()
  const provider = useAppStoreKey('settings', (settings) => forkCloudProvider(settings))
  const unconfigured = useAppStoreKey(
    'settings',
    (settings) => forkCloudProvider(settings) === 'blackfish' && !forkCloudDomain(settings)
  )
  const description =
    provider === 'none'
      ? t('fork.cloudAccount.none', 'No cloud: sign-in, the phone relay and share links are off.')
      : t(
          'fork.cloudAccount.description',
          'Sign-in, the phone relay, push, connectors and share links use this cloud. Switching asks you to sign in there.'
        )
  return (
    <>
      <SettingsRow
        label={forkCloudProviderRowLabel(t)}
        description={
          unconfigured
            ? `${description} ${t(
                'fork.stablyCloud.unconfigured',
                'This build has no Blackfish Cloud domain, so nothing is called until forkCloudDomain names one.'
              )}`
            : description
        }
        control={
          <ForkCloudProviderControl
            provider={provider}
            onChange={(next) =>
              void (next === 'none'
                ? appStoreActions.updateSettings({ forkCloudProvider: next })
                : switchForkSignInCloud(next))
            }
          />
        }
      />
      {/* BAD-1957: who may sign in to Blackfish Cloud by the owner's invite. */}
      {provider === 'blackfish' && !unconfigured ? <ForkCloudInvites /> : null}
    </>
  )
}
