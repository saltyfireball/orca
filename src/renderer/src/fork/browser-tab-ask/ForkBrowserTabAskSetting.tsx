// BAD-2240 (FORK.md "An agent asks before it uses a tab a person opened"): the switch, and what this
// computer's owner allowed since Orca started, to take back.
import React, { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { errorMessage } from '#shared/errors/error-message'
import {
  forkBrowserTabAskOn,
  type ForkBrowserTabGrant,
  type ForkBrowserTabGrantList
} from '#shared/fork/browser-tab-ask'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  SettingsRow,
  SettingsSubsectionHeader,
  SettingsSwitchRow
} from '../../components/settings/form-controls/SettingsFormControls'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

const HERE = { kind: 'local' } as const
const CALL = { timeoutMs: 15_000 }

export function ForkBrowserTabAskSetting({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const on = forkBrowserTabAskOn(settings)
  const [grants, setGrants] = useState<ForkBrowserTabGrant[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const allowed = await callRuntimeRpc<ForkBrowserTabGrantList>(
        HERE,
        'fork.browserTabs.allowed',
        {},
        CALL
      )
      setGrants(allowed.grants)
      setError(null)
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const takeBack = async (id: string): Promise<void> => {
    try {
      await callRuntimeRpc(HERE, 'fork.browserTabs.forget', { id }, CALL)
    } catch (caught) {
      setError(errorMessage(caught))
      return
    }
    await refresh()
  }

  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.browserTabAsk.title', 'Agents in your browser tabs')}
        description={t(
          'fork.browserTabAsk.description',
          'An agent asks once per site and chat before it uses a tab you opened, a tab of another workspace, or reads cookies. Tabs it opened itself are free. Chats on Full access are not asked.'
        )}
      />
      <SettingsSwitchRow
        label={t('fork.browserTabAsk.label', 'Ask before an agent uses my tabs')}
        description={t(
          'fork.browserTabAsk.help',
          'A run nobody started is refused instead, unless you allowed the site in that chat before.'
        )}
        checked={on}
        onChange={() => updateSettings({ forkBrowserTabAsk: !on })}
      />
      <SettingsRow
        label={t('fork.browserTabAsk.allowed', 'Allowed since Orca started')}
        description={
          error ??
          (grants?.length === 0
            ? t('fork.browserTabAsk.none', 'Nothing allowed yet.')
            : t('fork.browserTabAsk.allowedHelp', 'Taken back, the next use asks again.'))
        }
        control={
          <Button size="sm" variant="ghost" onClick={() => void refresh()}>
            {t('fork.browserTabAsk.refresh', 'Refresh')}
          </Button>
        }
      />
      {grants?.map(({ id, site, who }) => (
        <SettingsRow
          key={id}
          label={site}
          description={who}
          control={
            <Button size="sm" variant="ghost" onClick={() => void takeBack(id)}>
              {t('fork.browserTabAsk.takeBack', 'Take back')}
            </Button>
          }
        />
      ))}
    </section>
  )
}
