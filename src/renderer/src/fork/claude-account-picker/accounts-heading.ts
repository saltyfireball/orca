// BAD-1704 (FORK.md): the Claude picker's heading names the computer whose accounts it lists.
import type { Translate } from '@/i18n/use-translate'
import { useLocalComputerName } from './use-local-computer-name'

/** Null when the host has no name to show, so the stock "Accounts" heading stays. */
export function forkAccountsHeading(t: Translate, hostName: string | null | undefined) {
  const host = hostName?.trim()
  return host ? t('fork.claudeAccountPicker.accountsOn', 'Accounts on {{host}}', { host }) : null
}

/** The picker's heading: the remote host's label when one is given, else this computer's name
 *  (not for a WSL distro), else the stock "Accounts". One call in ClaudeSwitcherForOwner.tsx, which
 *  sits at its line budget (v1.4.310 merge). */
export function useForkAccountsHeading(
  t: Translate,
  remoteHostLabel: string | undefined,
  notWsl: boolean
): string {
  const localComputerName = useLocalComputerName(remoteHostLabel === undefined && notWsl)
  return (
    forkAccountsHeading(t, remoteHostLabel ?? localComputerName) ??
    t('auto.components.status.bar.AccountSwitchList.accounts', 'Accounts')
  )
}
