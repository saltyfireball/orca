// BAD-1060: a browser account that is not selected keeps a login whose access token lapses, and the
// usage menu then had nothing to show. Its own Claude CLI renews that login when it starts, so a
// lapsed reading is renewed through the same one-shot probe a chat uses (the account's folder, no
// browser, no prompt) and read again. At most once an hour per account; a failed renewal leaves the
// usual "Updates when Claude runs" text.
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { CLAUDE_MODEL_LIST_STDIN } from '../../../shared/agent-session/options/model-catalog/claude-model-list-probe'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  fetchInactiveClaudeAccountUsage,
  type InactiveClaudeAccount
} from '../../rate-limits/providers/claude/claude-managed-account-usage'
import type { ClaudeManagedAccountUsageOptions } from '../../rate-limits/providers/claude/claude-usage-fetch-options'

export const CLAUDE_LOGIN_RENEWAL_INTERVAL_MS = 60 * 60 * 1000
const RENEWAL_TIMEOUT_MS = 30_000

const INITIALIZE_STDIN = `${CLAUDE_MODEL_LIST_STDIN}${JSON.stringify({ type: 'control_request', request_id: 'orca-signin-discovery', request: { subtype: 'initialize' } })}\n`

export type ClaudeLoginRenewal = (home: string, signal?: AbortSignal) => Promise<void>

const attemptedAt = new Map<string, number>()

export async function renewClaudeLoginThroughCli(
  home: string,
  signal?: AbortSignal
): Promise<void> {
  const timeout = AbortSignal.timeout(RENEWAL_TIMEOUT_MS)
  // Loaded only when a renewal runs: the CLI probe chain reads CLI capabilities at import time,
  // which the usage pass that imports this module never needs.
  const { runClaudeListing } = await import('../../claude/model-catalog/claude-model-catalog-probe')
  await runClaudeListing(
    { resolveAuthPolicy: () => ({ account: 'managed' }) },
    {
      accountHomePath: home,
      stdin: INITIALIZE_STDIN,
      site: 'claude-usage-renewal',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    }
  )
}

export type RenewedUsageDeps = {
  renew?: ClaudeLoginRenewal
  now?: () => number
}

/** The inactive read, plus one renewal and a second read when the login's access token had lapsed. */
export async function fetchInactiveClaudeAccountUsageRenewing(
  account: InactiveClaudeAccount,
  options: ClaudeManagedAccountUsageOptions,
  deps: RenewedUsageDeps = {}
): Promise<ProviderRateLimits> {
  const first = await fetchInactiveClaudeAccountUsage(account, options)
  if (first.usageMetadata?.failureKind !== 'stale-token' || account.managedAuthRuntime === 'wsl') {
    return first
  }
  const router = getClaudeProfileRouter()
  const preparation = router?.accountUsagePreparation(account.id)
  // A token account, or one that runs on System default's login, has no folder login of its own to renew.
  if (!preparation || preparation.tokenUsage || preparation.provenance === 'system') {
    return first
  }
  const now = (deps.now ?? Date.now)()
  const last = attemptedAt.get(account.id)
  if (last !== undefined && now - last < CLAUDE_LOGIN_RENEWAL_INTERVAL_MS) {
    return first
  }
  attemptedAt.set(account.id, now)
  try {
    await (deps.renew ?? renewClaudeLoginThroughCli)(preparation.configDir, options.signal)
  } catch {
    return first
  }
  options.readsByHome?.delete(preparation.configDir)
  const second = await fetchInactiveClaudeAccountUsage(account, options)
  return second.status === 'ok' ? second : first
}
