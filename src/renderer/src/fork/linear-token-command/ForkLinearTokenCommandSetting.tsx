// Linear from a token command (BAD-1387, FORK.md "Linear on a host without Orca Cloud"): the command
// whose output is this host's Linear API key when it has no saved Linear connection.
import React from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { SettingsSubsectionHeader } from '../../components/settings/form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { ForkTextSetting } from '../idle-recovery/ForkTextSetting'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ForkLinearTokenCommandSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.linearTokenCommand.title', 'Linear from a command')}
        description={t(
          'fork.linearTokenCommand.description',
          "For a host with no Linear API key saved in Settings > Integrations and no Connect Linear login: Orca runs this command and uses what it prints as a Linear API key, kept in memory only. `orca linear`, card routing and every bot on the host then act as the key's user. Mentions and new issues still wake bots only through Orca Cloud. For a server, set forkLinearTokenCommand in its settings file."
        )}
      />
      <ForkTextSetting
        settings={settings}
        updateSettings={updateSettings}
        settingKey="forkLinearTokenCommand"
        label={t('fork.linearTokenCommand.label', 'Command')}
        description={t(
          'fork.linearTokenCommand.help',
          'Runs in your login shell and prints only the key, for example a secrets manager read. Empty: off.'
        )}
        disabled={false}
      />
    </section>
  )
}
