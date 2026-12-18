// Hosted cloud services (BAD-896, BAD-1887; FORK.md "One switch for upstream's cloud services" and
// "Blackfish Cloud provider"): one choice of who hosts every hosted service: upstream Orca,
// Blackfish Cloud or none.
import React from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  forkCloudDomain,
  forkCloudProvider,
  type ForkCloudProvider
} from '../../../../shared/fork/stably-cloud'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from '../../components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { ForkCloudInvites } from './ForkCloudInvites'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ForkStablyCloudSetting({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const provider = forkCloudProvider(settings)
  const help: Record<ForkCloudProvider, string> = {
    orca: t(
      'fork.stablyCloud.help.orca',
      "Upstream Orca's hosts (onorca.dev, orca.dev), as in the stock app."
    ),
    blackfish: t(
      'fork.stablyCloud.help.blackfish',
      "Blackfish Cloud's hosts, signed in with your GitHub account. A self-hosted copy sets forkCloudDomain, or one service's address with forkCloudLoginUrl, forkCloudConnectorUrl, forkCloudShareUrl, forkCloudPushUrl, forkCloudRelayUrl or forkCloudFeedsUrl."
    ),
    none: t(
      'fork.stablyCloud.help.none',
      'No hosted service is called. Direct phone pairing over your network or a VPN keeps working.'
    )
  }
  const unconfigured =
    provider === 'blackfish' && !forkCloudDomain(settings)
      ? ` ${t(
          'fork.stablyCloud.unconfigured',
          'This build has no Blackfish Cloud domain, so nothing is called until forkCloudDomain names one.'
        )}`
      : ''
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.stablyCloud.title', 'Cloud services')}
        description={t(
          'fork.stablyCloud.description',
          "Sign-in, the phone relay, phone push, connectors, share links, the what's-new feeds and the plugin install counts and safety list are hosted services, not part of this app. Choose who hosts them. Applies to new requests; restart to move services already running."
        )}
      />
      <SettingsRow
        label={t('fork.stablyCloud.label', 'Provider')}
        description={`${help[provider]}${unconfigured} ${t(
          'fork.stablyCloud.server',
          'On a server: `orca settings set forkCloudProvider blackfish --environment <name>`.'
        )}`}
        control={
          <ForkCloudProviderControl
            provider={provider}
            onChange={(next) => updateSettings({ forkCloudProvider: next })}
          />
        }
      />
      {provider === 'blackfish' && !unconfigured ? <ForkCloudInvites /> : null}
    </section>
  )
}

/** The Blackfish / Orca / None choice, shared with Settings > Account and cloud (BAD-1956). */
export function ForkCloudProviderControl({
  provider,
  onChange
}: {
  provider: ForkCloudProvider
  onChange: (next: ForkCloudProvider) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsSegmentedControl<ForkCloudProvider>
      value={provider}
      onChange={onChange}
      ariaLabel={t('fork.stablyCloud.title', 'Cloud services')}
      options={[
        { value: 'blackfish', label: t('fork.stablyCloud.blackfish', 'Blackfish') },
        { value: 'orca', label: t('fork.stablyCloud.orca', 'Orca') },
        { value: 'none', label: t('fork.stablyCloud.none', 'None') }
      ]}
    />
  )
}
