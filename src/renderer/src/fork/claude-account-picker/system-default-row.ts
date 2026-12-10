// BAD-1704 (FORK.md): the status bar's System default row names the login it stands for.
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'

export function forkSystemDefaultRowDetail(
  state: Pick<ClaudeRateLimitAccountsState, 'systemDefaultEmail'>,
  target: { runtime: 'host' | 'wsl' }
): { detail?: string } {
  // Why host only: systemDefaultEmail is the host folder's login, not a WSL distro's.
  const email = target.runtime === 'host' ? state.systemDefaultEmail?.trim() : undefined
  return email ? { detail: email } : {}
}
