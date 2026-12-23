// Fork hooks for claude-accounts/service.ts (BAD-906, FORK.md "Claude token accounts"). That
// upstream file sits at max-lines, so its one line is `installClaudeTokenAccountService(this)` in
// the constructor: the token account calls are built here (v1.4.310 merge; they were service
// methods before) and reach the service's own pieces by element access.
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeAccountService } from '../../claude-accounts/service'
import {
  addClaudeTokenAccount,
  checkClaudeTokenAccounts,
  type ClaudeTokenAccountDeps
} from './claude-token-account-registration'
import { setClaudeTokenAccountHost } from './claude-token-account-host'

// Upstream's own, passed on so service.ts keeps one import line for the fork (v1.4.320 merge).
export { runClaudeCommandProcess } from '../../claude-accounts/sign-in/claude-command-process'
export { runClaudePastedCodeLogin } from '../../claude-accounts/sign-in/claude-pasted-code-login'

/** The pieces a token account is added and checked with; this host's profile router joins them. */
function tokenAccountDeps(service: ClaudeAccountService): ClaudeTokenAccountDeps {
  const router = getClaudeProfileRouter()
  if (!router) {
    throw new Error('This host does not manage Claude accounts.')
  }
  const selection = service['selection']
  return {
    selection,
    settings: () => service['store'].getSettings(),
    runtimeAuth: service['runtimeAuth'],
    router,
    // BAD-939: already inside the mutation queue, so this must not queue again (selectAccount
    // waits for the add that is waiting for it, and every later add or remove stops behind it).
    select: (accountId) => {
      service['supersedePendingLogin']()
      return service['trackSelection'](() => selection.select(accountId))
    }
  }
}

/** Makes this service the one the token account RPC methods add to and check. */
export function installClaudeTokenAccountService(service: ClaudeAccountService): void {
  setClaudeTokenAccountHost({
    addTokenAccount: (params) =>
      service['serializeMutation'](() => addClaudeTokenAccount(tokenAccountDeps(service), params)),
    checkTokenAccounts: () => checkClaudeTokenAccounts(tokenAccountDeps(service))
  })
}
