// Blackfish connector host key (BAD-1889, FORK.md "Blackfish Cloud connector"): the key an operator
// issued for this host, used while the cloud provider is Blackfish and the host has no sign-in there.
import React, { useState } from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { forkBlackfishConnectorHostKey } from '../../../../shared/fork/blackfish-connector'
import {
  SettingsRow,
  SettingsSubsectionHeader
} from '../../components/settings/form-controls/SettingsFormControls'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ForkBlackfishConnectorSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  const saved = settings.forkBlackfishConnectorHostKey?.trim() ?? ''
  const [draft, setDraft] = useState<string | null>(null)
  const invalid = saved !== '' && forkBlackfishConnectorHostKey(settings) === null
  const commit = (): void => {
    if (draft !== null && draft.trim() !== saved) {
      updateSettings({ forkBlackfishConnectorHostKey: draft.trim() })
    }
    setDraft(null)
  }
  const label = t('fork.blackfishConnector.keyLabel', 'Host key')
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.blackfishConnector.title', 'Blackfish connector key')}
        description={t(
          'fork.blackfishConnector.description',
          "With the cloud provider set to Blackfish, this host's GitHub, Linear and Slack events come from the Blackfish connector. Until the host signs in there, the key its operator issued lets it connect. Empty: the host's sign-in is used. On a server: `orca settings set forkBlackfishConnectorHostKey <key> --environment <name>`."
        )}
      />
      <SettingsRow
        label={label}
        description={
          invalid
            ? t('fork.blackfishConnector.invalid', 'Not a Blackfish host key (bfk_...): not used.')
            : saved
              ? t('fork.blackfishConnector.saved', 'A key is saved. Clear the field to remove it.')
              : t('fork.blackfishConnector.help', 'Starts with bfk_. Kept on this host only.')
        }
        control={
          <Input
            variant="code"
            className="w-56"
            type="password"
            autoComplete="off"
            aria-label={label}
            value={draft ?? saved}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commit()
              }
            }}
          />
        }
      />
    </section>
  )
}
