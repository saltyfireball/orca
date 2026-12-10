// BAD-1704 (FORK.md): the Claude picker's heading names the computer whose accounts it lists.
import type { Translate } from '@/i18n/use-translate'

/** Null when the host has no name to show, so the stock "Accounts" heading stays. */
export function forkAccountsHeading(t: Translate, hostName: string | null | undefined) {
  const host = hostName?.trim()
  return host ? t('fork.claudeAccountPicker.accountsOn', 'Accounts on {{host}}', { host }) : null
}
