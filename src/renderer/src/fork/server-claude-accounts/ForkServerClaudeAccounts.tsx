// BAD-1154 (FORK.md): the status bar Claude account menu's Servers section. One row per paired
// server names the Claude account it uses; its submenu selects another there. Each server is read
// on its own when the menu opens, so an unreachable one reads as such and blocks no other.
import React, { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { AccountSwitchRowItem } from '@/components/status-bar/accounts/AccountSwitchRowItem'
import { useOpenClaudeAccountSettings } from '@/components/status-bar/accounts/claude-account-card-sign-in'
import { getClaudeAccountErrorDescription } from '@/lib/provider-accounts/provider-account-action-errors'
import {
  fetchProviderAccountsSnapshot,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { moveAccountChoices, usageText } from '../claude-account-move/use-fork-claude-move-accounts'
import {
  claudeAccountServers,
  hostSelectedClaudeAccountId,
  selectServerClaudeAccount
} from './server-claude-account-select'

export function ForkServerClaudeAccounts({ open }: { open: boolean }): React.JSX.Element | null {
  const t = useTranslate()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const servers = useMemo(() => claudeAccountServers(environments), [environments])
  // A web client has no saved servers of its own to choose from.
  if (servers.length === 0 || isWebClientLocation()) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('fork.serverClaudeAccounts.heading', 'Servers')}</DropdownMenuLabel>
      {servers.map((server) => (
        <ServerClaudeAccountRow key={server.id} server={server} open={open} />
      ))}
    </>
  )
}

type ServerRead =
  | { state: 'loading' }
  | { state: 'unreachable' }
  | { state: 'ready'; snapshot: ProviderAccountsSnapshot }

function ServerClaudeAccountRow({
  server,
  open
}: {
  server: PublicKnownRuntimeEnvironment
  open: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const target = useMemo<RuntimeClientTarget>(
    () => ({ kind: 'environment', environmentId: server.id }),
    [server.id]
  )
  const [read, setRead] = useState<ServerRead>({ state: 'loading' })
  const [switching, setSwitching] = useState(false)
  const openSettings = useOpenClaudeAccountSettings(target, false)

  useEffect(() => {
    if (!open) {
      return
    }
    let live = true
    setRead({ state: 'loading' })
    fetchProviderAccountsSnapshot(target).then(
      (snapshot) => live && setRead({ state: 'ready', snapshot }),
      () => live && setRead({ state: 'unreachable' })
    )
    return () => {
      live = false
    }
  }, [open, target])

  const snapshot = read.state === 'ready' ? read.snapshot : null
  const choices = snapshot ? moveAccountChoices(snapshot.claude, snapshot.rateLimits) : []
  const selectedId = snapshot ? hostSelectedClaudeAccountId(snapshot.claude) : undefined
  const selected = choices.find((choice) => choice.id === selectedId)
  const status =
    read.state === 'unreachable'
      ? t('fork.serverClaudeAccounts.unreachable', 'Unreachable')
      : read.state === 'loading'
        ? t('fork.serverClaudeAccounts.loading', 'Loading...')
        : (selected?.label ?? t('fork.accountMove.systemDefault', 'System default'))

  const select = async (accountId: string | null, label: string): Promise<void> => {
    if (!snapshot || switching) {
      return
    }
    setSwitching(true)
    try {
      const claude = await selectServerClaudeAccount(server.id, accountId, snapshot.claude)
      setRead({ state: 'ready', snapshot: { ...snapshot, claude } })
      toast.success(
        t('fork.serverClaudeAccounts.selected', 'Claude on {{server}} now uses {{account}}.', {
          server: server.name,
          account: label
        })
      )
    } catch (error) {
      toast.error(
        t(
          'fork.serverClaudeAccounts.failed',
          'Could not change the Claude account on {{server}}.',
          {
            server: server.name
          }
        ),
        { description: getClaudeAccountErrorDescription(error) }
      )
    } finally {
      setSwitching(false)
    }
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <span className="min-w-0 truncate">{server.name}</span>
        <span className="ml-auto max-w-40 truncate pl-4 text-xs text-muted-foreground">
          {status}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-64">
        {read.state === 'unreachable' ? (
          <DropdownMenuItem disabled>
            {t('fork.serverClaudeAccounts.readFailed', 'Could not reach this server.')}
          </DropdownMenuItem>
        ) : null}
        {read.state === 'loading' ? (
          <DropdownMenuItem disabled>
            {t('fork.accountMove.loading', 'Loading accounts...')}
          </DropdownMenuItem>
        ) : null}
        {choices.map((choice) => (
          <AccountSwitchRowItem
            key={choice.id ?? 'system'}
            label={choice.label}
            detail={usageText(choice, t)}
            active={choice.id === selectedId}
            disabled={switching || choice.id === selectedId}
            onSelect={(event) => {
              event.preventDefault()
              void select(choice.id, choice.label)
            }}
          />
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openSettings}>
          {t('fork.serverClaudeAccounts.openSettings', 'Open in Settings...')}
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
