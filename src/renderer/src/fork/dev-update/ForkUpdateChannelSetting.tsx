// Update channel (BAD-905, FORK.md "Dev build lane"): Settings > Blackfish > About. Release is the
// default; Dev also offers the newest dev build when it is newer than the app and the newest release.
import React from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { forkUpdateChannel, type ForkUpdateChannel } from '../../../../shared/fork/update-channel'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from '../../components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ForkUpdateChannelSetting({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const channel = forkUpdateChannel(settings)
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.updateChannel.title', 'Update channel')}
        description={t(
          'fork.updateChannel.description',
          'Release offers the published releases. Dev also offers the newest dev build, built from the latest main before a release is cut, when it is newer than this app and the newest release. A dev build is for live checks and can be less settled than a release. Applies at the next update check.'
        )}
      />
      <SettingsRow
        label={t('fork.updateChannel.label', 'Channel')}
        description={t(
          'fork.updateChannel.help',
          'macOS only. Switch back to Release to follow releases alone; a newer release is still offered on Dev. Set it on a server with `orca settings set forkUpdateChannel dev`.'
        )}
        control={
          <SettingsSegmentedControl<ForkUpdateChannel>
            value={channel}
            onChange={(next) => updateSettings({ forkUpdateChannel: next })}
            ariaLabel={t('fork.updateChannel.title', 'Update channel')}
            options={[
              { value: 'release', label: t('fork.updateChannel.release', 'Release') },
              { value: 'dev', label: t('fork.updateChannel.dev', 'Dev') }
            ]}
          />
        }
      />
    </section>
  )
}
