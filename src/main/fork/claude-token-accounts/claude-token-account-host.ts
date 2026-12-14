// BAD-906: the Claude account service of this process, for the RPC methods that add and check
// token accounts. The desktop and orcad each build one when they start their accounts.
import type { ForkClaudeTokenAddParamsValue } from '../../../shared/fork/claude-token-accounts'
import type { ClaudeRateLimitAccountsState } from '../../../shared/agent-accounts/managed-account-types'

/** The token account calls of this host's Claude account service. */
export type ForkClaudeTokenAccountHost = {
  /** Adds a host account that signs in from the token or key its command prints. */
  addTokenAccount: (params: ForkClaudeTokenAddParamsValue) => Promise<ClaudeRateLimitAccountsState>
  /** Runs each token account's command once, so the list says whether it answered. */
  checkTokenAccounts: () => Promise<ClaudeRateLimitAccountsState>
}

let installed: ForkClaudeTokenAccountHost | undefined

export function setClaudeTokenAccountHost(host: ForkClaudeTokenAccountHost | undefined): void {
  installed = host
}

export function claudeTokenAccountService(): ForkClaudeTokenAccountHost {
  if (!installed) {
    throw new Error('This host does not manage Claude accounts.')
  }
  return installed
}
