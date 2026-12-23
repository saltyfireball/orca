// When a refused usage-limit continue goes again, out of upstream's
// structured-agent-session-usage-limit-disposition.ts, which sits at max-lines (v1.4.320 merge).
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueAttempt } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'

/** After a refused continue the next try waits 1, 2, 4 then 8 minutes; 0 before the first. */
export const usageLimitRetryAt = (attempt: { count: number; at: number } | undefined): number =>
  attempt && attempt.count > 0 ? attempt.at + 60_000 * 2 ** (attempt.count - 1) : 0

/** Fork (BAD-2021): a scheduled continue a refusal pushed past its reset says when it tries again. */
export function withRetryAt(
  published: NonNullable<AgentSessionStatusSummary['usageLimitContinue']>,
  cut: HostUsageLimitCut,
  attempt: (UsageLimitContinueAttempt & { at?: number }) | undefined,
  now: number | undefined
): NonNullable<AgentSessionStatusSummary['usageLimitContinue']> {
  if (
    published.state !== 'scheduled' ||
    now === undefined ||
    attempt?.at === undefined ||
    attempt.identity !== switchFreeIdentity(cut)
  ) {
    return published
  }
  const retryAt = usageLimitRetryAt({ count: attempt.count, at: attempt.at })
  return retryAt > now && retryAt > (published.continueAt ?? published.resetsAt)
    ? { ...published, retryAt }
    : published
}
