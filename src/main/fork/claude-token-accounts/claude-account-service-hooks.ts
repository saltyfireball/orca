// Fork hooks for claude-accounts/service.ts (BAD-906, FORK.md "Claude token accounts"). That
// upstream file sits at max-lines, so the token account pieces come through this one import.
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeTokenAccountDeps } from './claude-token-account-registration'

export type { ForkClaudeTokenAddParamsValue } from '../../../shared/fork/claude-token-accounts'
export type { ClaudeTokenAccountDeps } from './claude-token-account-registration'
export {
  addClaudeTokenAccount,
  checkClaudeTokenAccounts
} from './claude-token-account-registration'
export { installClaudeTokenAccountService } from './claude-token-account-host'

/** The pieces a token account is added and checked with; this host's profile router joins them. */
export function tokenAccountDeps(
  parts: Omit<ClaudeTokenAccountDeps, 'router'>
): ClaudeTokenAccountDeps {
  const router = getClaudeProfileRouter()
  if (!router) {
    throw new Error('This host does not manage Claude accounts.')
  }
  return { ...parts, router }
}
