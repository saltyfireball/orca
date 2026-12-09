// Linear from a token command (BAD-1387, FORK.md "Linear on a host without Orca Cloud"): the command
// whose output is a host's Linear API key when it has no saved Linear connection. The picker names
// the host the command field edits: this computer, or a paired server (written there through
// fork.linearTokenCommand.set). Below it, every host's command and how it reaches Linear now.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  SettingsRow,
  SettingsSubsectionHeader
} from '../../components/settings/form-controls/SettingsFormControls'
import { SettingsHostScopePicker } from '@/components/settings/host-scope/SettingsHostScopePicker'
import { boundHostList } from '@/components/host-picker/bounded-host-list'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getLocalExecutionHostLabel } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  hostKey,
  readHostLinearTokenCommand,
  setServerLinearTokenCommand,
  type HostLinearTokenCommand
} from './linear-token-command-host-client'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

type Host = { target: RuntimeClientTarget; name: string }

const LOCAL: RuntimeClientTarget = { kind: 'local' }

function describeHost(entry: HostLinearTokenCommand | undefined, t: Translate): string {
  if (!entry || entry.state === 'loading') {
    return t('fork.linearTokenCommand.hostLoading', 'Checking...')
  }
  if (entry.state === 'unsupported') {
    return t('fork.linearTokenCommand.hostUnsupported', 'Update Orca there to set this.')
  }
  if (entry.state === 'error') {
    return t('fork.linearTokenCommand.hostError', 'Could not reach it: {{message}}', {
      message: entry.message
    })
  }
  const { command, linear, viewer } = entry.status
  const commandText = command.trim()
    ? t('fork.linearTokenCommand.hostCommand', 'Command: {{command}}', {
        command: command.trim()
      })
    : t('fork.linearTokenCommand.hostOff', 'Command: off')
  const user = viewer ? `${viewer.name} (${viewer.organization})` : ''
  const linearText =
    linear === 'command'
      ? t('fork.linearTokenCommand.viaCommand', 'Linear: connected via command as {{user}}', {
          user
        })
      : linear === 'saved'
        ? t('fork.linearTokenCommand.viaSaved', 'Linear: connected with a saved key or login')
        : linear === 'failing'
          ? t('fork.linearTokenCommand.failing', 'Linear: not connected, the command gave no key')
          : t('fork.linearTokenCommand.notConnected', 'Linear: not connected')
  return `${commandText}. ${linearText}`
}

export function ForkLinearTokenCommandSetting({
  settings,
  updateSettings
}: Props): React.JSX.Element {
  const t = useTranslate()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const [target, setTarget] = useState<RuntimeClientTarget>(LOCAL)
  const [statuses, setStatuses] = useState<Record<string, HostLinearTokenCommand>>({})
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null)
  // A web client is already scoped to its one host.
  const showHosts = !isWebClientLocation() && environments.length > 0
  const hosts: Host[] = [
    {
      target: LOCAL,
      name: translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
    },
    ...(showHosts
      ? environments.map((environment) => ({
          target: {
            kind: 'environment' as const,
            environmentId: environment.id
          },
          name: environment.name
        }))
      : [])
  ]
  // At most HOST_LIST_ROW_LIMIT rows, as every host list draws.
  const listed = boundHostList(
    hosts.map((host) => ({ ...host, id: hostKey(host.target), label: host.name }))
  )
  const localCommand = settings.forkLinearTokenCommand ?? ''
  const environmentList = showHosts
    ? environments.map((environment) => environment.id).join('\n')
    : ''
  // A slower answer from an earlier read or write must not undo a later one.
  const generations = useRef<Record<string, number>>({})
  const track = useCallback((owner: string, answer: Promise<HostLinearTokenCommand>): void => {
    const generation = (generations.current[owner] ?? 0) + 1
    generations.current[owner] = generation
    setStatuses((prev) => ({ ...prev, [owner]: { state: 'loading' } }))
    void answer.then((entry) => {
      if (generations.current[owner] === generation) {
        setStatuses((prev) => ({ ...prev, [owner]: entry }))
      }
    })
  }, [])
  const refresh = useCallback(
    (owner: RuntimeClientTarget): void => track(hostKey(owner), readHostLinearTokenCommand(owner)),
    [track]
  )

  // This computer is read again whenever its saved command changes.
  useEffect(() => refresh(LOCAL), [refresh, localCommand])
  useEffect(() => {
    for (const environmentId of environmentList ? environmentList.split('\n') : []) {
      refresh({ kind: 'environment', environmentId })
    }
  }, [refresh, environmentList])

  const key = hostKey(target)
  const picked = target.kind === 'environment' ? statuses[key] : undefined
  const saved =
    target.kind === 'local' ? localCommand : picked?.state === 'ready' ? picked.status.command : ''
  const editable = target.kind === 'local' || picked?.state === 'ready'
  const commit = (): void => {
    if (!draft || draft.key !== key) {
      setDraft(null)
      return
    }
    const text = draft.text.trim()
    setDraft(null)
    if (text === saved.trim()) {
      return
    }
    if (target.kind === 'local') {
      updateSettings({ forkLinearTokenCommand: text })
      return
    }
    track(key, setServerLinearTokenCommand(target.environmentId, text))
  }
  const label = t('fork.linearTokenCommand.label', 'Command')

  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.linearTokenCommand.title', 'Linear from a command')}
        description={t(
          'fork.linearTokenCommand.description',
          "For a host with no Linear API key saved in Settings > Integrations and no Connect Linear login: Orca runs this command on that host and uses what it prints as a Linear API key, kept in memory only. `orca linear`, card routing and every bot on the host then act as the key's user. Mentions and new issues still wake bots only through Orca Cloud. Choose the host: this computer or a paired server."
        )}
      />
      {showHosts ? (
        <SettingsRow
          label={t('fork.linearTokenCommand.hostLabel', 'Host')}
          description={t(
            'fork.linearTokenCommand.hostHint',
            'The command below is saved on this host and runs there.'
          )}
          control={
            <SettingsHostScopePicker
              scope={{ target, available: true }}
              environments={environments}
              onChoose={(choice) => {
                setDraft(null)
                setTarget(choice)
                // A host that could not be reached is tried again when chosen.
                if (statuses[hostKey(choice)]?.state === 'error') {
                  refresh(choice)
                }
              }}
            />
          }
        />
      ) : null}
      <SettingsRow
        label={label}
        description={t(
          'fork.linearTokenCommand.help',
          'Runs in the login shell of the host and prints only the key, for example a secrets manager read. Empty: off.'
        )}
        control={
          <Input
            variant="code"
            className="w-56"
            aria-label={label}
            disabled={!editable}
            value={draft?.key === key ? draft.text : saved}
            onChange={(event) => setDraft({ key, text: event.target.value })}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commit()
              }
            }}
          />
        }
      />
      <ul
        className="space-y-1 text-xs text-muted-foreground"
        aria-label={t('fork.linearTokenCommand.hostsLabel', 'Linear on each host')}
      >
        {listed.shown.map((row) => (
          <li key={row.id}>
            <span className="font-medium text-foreground">{row.name}</span>
            {': '}
            {describeHost(statuses[row.id], t)}
          </li>
        ))}
      </ul>
      <HostListOverflowNote hiddenCount={listed.hiddenCount} />
    </section>
  )
}
