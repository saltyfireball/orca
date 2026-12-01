// Automation limit hold (FORK.md, BAD-1332): the account a new run starts on (the host's selected
// Claude or Codex account, or System default), as the usage snapshot shows it. Usage numbers and
// account names only; nothing here reads a token or a credential path.
import { rateLimitSpentUntil } from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AutomationAccountState } from '../../../shared/fork/automation-limit-hold'
import type { PooledLimitsSnapshot } from '../pooled-limits/pooled-limits-machine'
import type { AutomationLimitProvider } from './automation-limit-hold'

function spentUntil(reading: ProviderRateLimits | null | undefined): number | null | undefined {
  return reading?.status === 'ok' ? rateLimitSpentUntil(reading) : undefined
}

export function automationAccountState(
  snapshot: PooledLimitsSnapshot,
  provider: AutomationLimitProvider
): AutomationAccountState {
  if (provider === 'claude') {
    const state = snapshot.claude
    const active =
      state.activeAccountId === null
        ? undefined
        : state.accounts.find((account) => account.id === state.activeAccountId)
    return {
      label: active
        ? active.displayName || active.email
        : (state.systemDefaultEmail ?? 'System default'),
      // An account whose folder holds no login but runs on System default can still start.
      signedOut: active?.needsSignIn === true && active.runsOnSystemDefault !== true,
      spentUntil: spentUntil(snapshot.rateLimits?.claude)
    }
  }
  const state = snapshot.codex
  const active =
    state.activeAccountId === null
      ? undefined
      : state.accounts.find((account) => account.id === state.activeAccountId)
  return {
    label: active
      ? active.displayName || active.email
      : (state.systemDefault?.email ?? 'System default'),
    // Codex sign-in is not read here: an API key in the environment can run it without one.
    signedOut: false,
    spentUntil: spentUntil(snapshot.rateLimits?.codex)
  }
}
