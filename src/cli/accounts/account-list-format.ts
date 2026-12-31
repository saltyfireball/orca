import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import type {
  ClaudeMismatchedFolderLogin,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  getClaudeOrganizationLabel,
  getManagedAccountInlineLabel,
  getOptionalEmailAccountInlineLabel
} from '../../shared/agent-accounts/managed-account-display-names'
import {
  CLAUDE_TOKEN_KIND_LABEL,
  type ClaudeTokenAuthSummary
} from '../../shared/fork/claude-token-accounts'

type AccountsBlock = {
  accounts: readonly {
    id: string
    email: string
    displayName?: string
    needsSignIn?: true
    mismatchedLogin?: ClaudeMismatchedFolderLogin
    organizationName?: string | null
    organizationUuid?: string | null
    tokenAuth?: ClaudeTokenAuthSummary
  }[]
  activeAccountId: string | null
  activeAccountIdsByRuntime?: {
    host: string | null
    wsl: Record<string, string | null>
  }
}

export function formatDataAccounts(label: string, state: ManagedDataAccountsState): string {
  const system = `  system  System default${state.activeAccountId === null ? ' (active)' : ''}`
  if (state.accounts.length === 0) {
    return `No managed ${label} accounts.\n${system}`
  }
  return `Managed ${label} accounts (${state.accounts.length}):\n${system}\n${state.accounts
    .map(
      (account) =>
        `  ${account.id}  ${account.label}${account.id === state.activeAccountId ? ' (active)' : ''}`
    )
    .join('\n')}`
}

/** BAD-906: a token account's kind and whether its command answered; never the value. */
function tokenAccountNote(auth: ClaudeTokenAuthSummary | undefined): string {
  if (!auth) {
    return ''
  }
  const state = auth.status
  const status =
    state?.state === 'ok'
      ? 'command answered'
      : state?.state === 'failed'
        ? `command failed: ${state.message}`
        : 'command not checked yet'
  return ` [${CLAUDE_TOKEN_KIND_LABEL[auth.kind]}, ${status}]`
}

export function formatAccountsBlock(label: string, block: AccountsBlock): string {
  const hostAccountId = block.activeAccountIdsByRuntime?.host ?? block.activeAccountId
  const system = `  system  ${label} CLI login${hostAccountId === null ? ' (active)' : ''}`
  if (block.accounts.length === 0) {
    return `No managed ${label} accounts.\n${system}`
  }
  const activeAccountIds = new Set([
    block.activeAccountId,
    block.activeAccountIdsByRuntime?.host,
    ...Object.values(block.activeAccountIdsByRuntime?.wsl ?? {})
  ])
  // Why the id: `orca account select --account` needs it when one email signs into several orgs.
  const lines = block.accounts.map((account) => {
    const organization = getClaudeOrganizationLabel(account)
    const mismatchedOrg = account.mismatchedLogin
      ? getClaudeOrganizationLabel(account.mismatchedLogin)
      : null
    const mismatched = account.mismatchedLogin
      ? mismatchedOrg
        ? `${account.mismatchedLogin.email} (${mismatchedOrg})`
        : account.mismatchedLogin.email
      : null
    const signInHint = mismatched
      ? ` (signed in as ${mismatched} instead; sign in again in Orca Settings > AI Provider Accounts)`
      : account.needsSignIn
        ? ' (sign in again in Orca Settings > AI Provider Accounts)'
        : ''
    return `  ${account.id}  ${getManagedAccountInlineLabel(account)}${
      organization ? `  ${organization}` : ''
    }${activeAccountIds.has(account.id) ? ' (active)' : ''}${tokenAccountNote(account.tokenAuth)}${signInHint}`
  })
  return `Managed ${label} accounts (${block.accounts.length}):\n${system}\n${lines.join('\n')}`
}

/** Antigravity has no system default: one saved account always owns the native login. */
export function formatAntigravityAccounts(state: AntigravityAccountState): string {
  if (state.accounts.length === 0) {
    return 'No managed Antigravity accounts.'
  }
  return `Managed Antigravity accounts (${state.accounts.length}):\n${state.accounts
    .map(
      (account) =>
        `  ${account.id}  ${getOptionalEmailAccountInlineLabel(account, account.subject ?? account.id)}${
          account.id === state.activeAccountId ? ' (active)' : ''
        }${
          // An agy still running on another account can hold the login between launches.
          account.id === state.selectedAccountId && account.id !== state.activeAccountId
            ? ' (selected)'
            : ''
        }`
    )
    .join('\n')}`
}
