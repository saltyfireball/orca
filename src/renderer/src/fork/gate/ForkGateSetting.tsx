// BAD-2016 (FORK.md "Build slots"): how many builds and test suites `orca gate run` lets run at
// once on this machine. The main process reads it on every check, so a change applies at once.
import { useState } from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  FORK_GATE_DEFAULT_SLOTS,
  FORK_GATE_MAX_SLOTS,
  forkGateSlotsOf
} from '../../../../shared/fork/gate'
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

export function ForkGateSetting({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<string | null>(null)
  const slots = forkGateSlotsOf(settings)
  const label = t('fork.gate.setting.slots', 'Builds and test suites at once')
  const commit = (): void => {
    const parsed = Number.parseInt(draft ?? '', 10)
    setDraft(null)
    if (Number.isFinite(parsed)) {
      updateSettings({ forkGateSlots: Math.min(FORK_GATE_MAX_SLOTS, Math.max(1, parsed)) })
    }
  }
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.gate.setting.title', 'Build slots')}
        description={t(
          'fork.gate.setting.description',
          'Agents that wrap a heavy command as orca gate run -- <command> take turns: past this many, the next one waits for a slot. The workers panel shows who runs and who waits.'
        )}
      />
      <SettingsRow
        label={label}
        description={t('fork.gate.setting.slotsHelp', 'Default {{count}}.', {
          count: FORK_GATE_DEFAULT_SLOTS
        })}
        control={
          <Input
            type="number"
            min={1}
            max={FORK_GATE_MAX_SLOTS}
            aria-label={label}
            className="w-20"
            value={draft ?? String(slots)}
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
