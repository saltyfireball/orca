// Limit carry-on (FORK.md, BAD-1059): this host's Claude accounts as switch candidates, from the
// accounts snapshot the usage roster shows. Usage numbers and account names only.
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import {
  rateLimitShowsRoom,
  rateLimitSpentUntil
} from '../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { LimitSwitchCandidate } from '../../../shared/fork/limit-carry-on'
import type { PooledLimitsSnapshot } from '../pooled-limits/pooled-limits-machine'
import { readPausedAccountIds, type PausedAccounts } from '../../../shared/settings/paused-accounts'

/** A reading older than this no longer says whether an account has room. */
export const LIMIT_SWITCH_READING_MAX_AGE_MS = 30 * 60_000

function usageOf(
  reading: ProviderRateLimits | null | undefined,
  now: number
): LimitSwitchCandidate['usage'] {
  if (!reading || reading.status !== 'ok') {
    return 'unknown'
  }
  if (rateLimitSpentUntil(reading) !== undefined) {
    return now < (rateLimitSpentUntil(reading) ?? Number.POSITIVE_INFINITY) ? 'spent' : 'unknown'
  }
  return now - reading.updatedAt <= LIMIT_SWITCH_READING_MAX_AGE_MS && rateLimitShowsRoom(reading)
    ? 'room'
    : 'unknown'
}

/** Every saved Claude account of this host, then System default, with what its usage shows and
 *  whether the owner paused it (BAD-1585: the same list upstream's automatic switching reads). */
export function limitSwitchCandidates(
  snapshot: PooledLimitsSnapshot,
  now: number,
  settings: { pausedAccounts?: PausedAccounts } | null = null
): LimitSwitchCandidate[] {
  const limits = snapshot.rateLimits
  const active = limits?.claude
  const activeId = snapshot.claude.activeAccountId
  const inactive = limits?.inactiveClaudeAccounts ?? []
  const paused = readPausedAccountIds(settings ?? {}, 'claude')
  const pausedEmails = new Set(
    snapshot.claude.accounts
      .filter((account) => paused.has(account.id))
      .map((account) => account.email.trim().toLowerCase())
  )
  const systemEmail = snapshot.claude.systemDefaultEmail?.trim().toLowerCase()
  const out: LimitSwitchCandidate[] = snapshot.claude.accounts
    // An account that needs a sign-in cannot launch a chat.
    .filter((account) => account.needsSignIn !== true)
    .map((account) => {
      const reading =
        account.id === activeId
          ? active
          : inactive.find((entry) => entry.accountId === account.id)?.rateLimits
      const kind = account.tokenAuth
        ? account.tokenAuth.kind === 'api-key'
          ? 'api-key'
          : 'token'
        : 'browser'
      return {
        accountId: account.id,
        label: account.displayName || account.email,
        kind,
        usage: usageOf(reading, now),
        ...(paused.has(account.id) ? { paused: true } : {})
      }
    })
  const systemReading =
    activeId === null
      ? active
      : inactive.find((entry) => entry.accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude)
          ?.rateLimits
  out.push({
    accountId: null,
    label: snapshot.claude.systemDefaultEmail ?? 'System default',
    kind: 'browser',
    usage: usageOf(systemReading, now),
    // System default holding a paused account's login spends that account.
    ...(paused.has(HOST_SYSTEM_DEFAULT_USAGE_IDS.claude) ||
    (systemEmail !== undefined && pausedEmails.has(systemEmail))
      ? { paused: true }
      : {})
  })
  return out
}
