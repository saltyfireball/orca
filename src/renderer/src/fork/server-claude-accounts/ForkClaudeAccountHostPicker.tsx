// BAD-1154 (FORK.md): Settings > Accounts > Claude names the host its rows act on, with a picker for
// this computer or any paired server. It moves the same host scope as the picker at the top of
// Settings, so selecting a row below selects on that host (accounts.selectClaude there).
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { SettingsHostScopePicker } from '@/components/settings/host-scope/SettingsHostScopePicker'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export function ForkClaudeAccountHostPicker({
  owner
}: {
  owner: RuntimeClientTarget
}): React.JSX.Element | null {
  const t = useTranslate()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  // A web client is already scoped to its one server.
  if (isWebClientLocation() || (environments.length === 0 && owner.kind === 'local')) {
    return null
  }
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 px-3 py-2">
      <div className="min-w-0 space-y-0.5">
        <div className="text-sm font-medium">
          {t('fork.serverClaudeAccounts.hostLabel', 'Accounts on')}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'fork.serverClaudeAccounts.hostHint',
            'This computer or a paired server. Selecting an account below changes it on that host.'
          )}
        </p>
      </div>
      <SettingsHostScopePicker
        scope={{ target: owner, available: true }}
        environments={environments}
        onChoose={(hostScope) =>
          openSettingsTarget({
            pane: 'accounts',
            repoId: null,
            sectionId: 'accounts-claude',
            hostScope
          })
        }
      />
    </div>
  )
}
