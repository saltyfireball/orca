// Fork hooks for claude-account-selection.ts, which sits at max-lines (BAD-1640): token accounts
// (BAD-906) through one namespace import, each hook one call in place of upstream's own
// `summarize` (the selection passes its own in, so the class reads it), reading the selection's
// private parts by name (type-checked).
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeAccountSelection } from '../../claude-accounts/selection/claude-account-selection'
import { claudeTokenStatus } from './claude-token-status'

// One of the selection's own imports, through this one line (v1.4.305 merge: the file is at max-lines).
export { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'

type Summary = ReturnType<ClaudeAccountSelection['savedSummary']>
type Own = (account: ClaudeManagedAccount, mode?: 'folders') => Summary

/** A token account has no folder login; its command is its sign-in. Others are upstream's. */
export function summarize(
  selection: ClaudeAccountSelection,
  account: ClaudeManagedAccount,
  own: Own = selection['summarize'],
  mode?: 'folders'
): Summary {
  if (!account.tokenAuth || account.managedAuthRuntime === 'wsl') {
    return own.call(selection, account, mode)
  }
  return {
    ...selection['savedSummary'](account),
    home: selection['runtimeAuth'].router.accountHome(account.id),
    tokenAuth: { ...account.tokenAuth, status: claudeTokenStatus(account.id) }
  }
}

/** The same for a select's sign-in check, which reads no folder login for a token account. */
export function summarizeToSelect(
  selection: ClaudeAccountSelection,
  account: ClaudeManagedAccount
): Summary {
  const summary = summarize(selection, account)
  return summary.tokenAuth ? { ...summary, home: undefined } : summary
}
