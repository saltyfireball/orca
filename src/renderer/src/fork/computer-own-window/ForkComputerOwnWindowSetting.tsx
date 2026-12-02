// Computer use and Orca's own windows (FORK.md, BAD-1376): off. `orca computer` may read Orca's own
// windows but not click, type or press keys in them, so an agent cannot answer its own approval cards or
// flip its own guard switches. `orca settings` refuses to write this one: only this screen does.
import React from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { readComputerUseAllowOrcaWindows } from '../../../../shared/fork/computer-own-window'
import {
  SettingsSubsectionHeader,
  SettingsSwitchRow
} from '../../components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ForkComputerOwnWindowSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  const allowed = readComputerUseAllowOrcaWindows(settings)
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.computerOwnWindow.title', 'Computer use in Orca windows')}
        description={t(
          'fork.computerOwnWindow.description',
          "`orca computer` can read Orca's own windows (snapshots, screenshots) but not click, type or press keys in them, so an agent cannot answer an approval card or switch a guard off. A browser tab showing Orca's web client is not covered."
        )}
      />
      <SettingsSwitchRow
        label={t('fork.computerOwnWindow.label', 'Allow input in Orca windows')}
        description={t(
          'fork.computerOwnWindow.help',
          'For your own live checks of the app. Only this screen sets it; no agent command can.'
        )}
        checked={allowed}
        onChange={() => updateSettings({ forkComputerUseAllowOrcaWindows: !allowed })}
      />
    </section>
  )
}
