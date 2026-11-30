// BAD-1154 (FORK.md): a paired server's selected Claude account, chosen from the app. The select is
// the same accounts.selectClaude call `orca account select --agent claude --environment` makes.
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { selectClaudeProviderAccount } from '@/runtime/provider-accounts/observations/runtime-provider-account-selection'
import { handleRunningClaudeSessionsAfterSwitch } from '@/lib/provider-accounts/claude-account-switch-sessions'

/** The account the server's own (not WSL) Claude launches use; null is System default. */
export function hostSelectedClaudeAccountId(claude: ClaudeRateLimitAccountsState): string | null {
  return claude.activeAccountIdsByRuntime
    ? claude.activeAccountIdsByRuntime.host
    : claude.activeAccountId
}

/** Paired servers with Claude accounts of their own: a WSL host's are this desktop's distro accounts. */
export function claudeAccountServers(
  environments: readonly PublicKnownRuntimeEnvironment[]
): PublicKnownRuntimeEnvironment[] {
  return environments.filter((environment) => environment.orcadDeployment?.kind !== 'wsl')
}

/** Selects `accountId` (null: System default) on the server; returns its new account list. */
export async function selectServerClaudeAccount(
  environmentId: string,
  accountId: string | null,
  before: ClaudeRateLimitAccountsState
): Promise<ClaudeRateLimitAccountsState> {
  const owner: RuntimeClientTarget = { kind: 'environment', environmentId }
  const { runningSessions, ...after } = await selectClaudeProviderAccount(owner, {
    accountId,
    runtime: 'host'
  })
  if (runningSessions) {
    // The server moved (or asked about) its own running chats; this says what it did.
    void handleRunningClaudeSessionsAfterSwitch({
      owner,
      target: { runtime: 'host' },
      before: { state: before, accountId: hostSelectedClaudeAccountId(before) },
      after: { state: after, accountId: hostSelectedClaudeAccountId(after) },
      hostMove: runningSessions
    })
  }
  return after
}
