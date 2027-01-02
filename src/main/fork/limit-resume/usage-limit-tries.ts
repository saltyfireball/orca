// Refused automatic continues (FORK.md, BAD-2021): how many tries a usage-limit stop has used, as its
// journal shows them. Two kinds of refusal never come back through the sweep's own send: a continue
// whose agent could not start, and a turn the provider refused again past the reset it had named.
// Both count as tries of the same 1, 2, 4 and 8 minute backoff, also after a restart.
import { unsentUsageLimitContinueAt } from '#shared/fork/unsent-usage-limit-continue'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { JournalStatusItem } from '../../native-chat/agent-session-journal/status/journal-status-items'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  attemptIdentity,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitTrackedAttempt } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-send'

/** What the journal adds to a cut: the sweep's unsent continues of it, and its late refusals. */
export type ForkUsageLimitTries = {
  /** When each continue that never reached the agent was sent, newest first. */
  unsentAt?: number[]
  /** Turns in a row, this one included, that the provider refused after the reset it named. */
  lateRefusals?: number
}

export const unsentTries = (sends: readonly AgentJournalSubmission[]): ForkUsageLimitTries =>
  sends.length > 0
    ? { unsentAt: sends.flatMap((send) => unsentUsageLimitContinueAt(send) ?? []) }
    : {}

/** True when the provider refused this turn although the reset it named had already passed. */
function refusedLate(item: JournalStatusItem['item'], limit: AgentSessionUsageLimit): boolean {
  const end = readAgentJournalTurn(item.body)?.completedAt ?? item.recoveredAt
  return limit.resetsAt !== undefined && end !== undefined && limit.resetsAt <= end
}

/** Counts a chain's links. A late refusal is a try of the continue before it, not a link of its own:
 *  otherwise a chat that has already been through some limits would get fewer tries. */
export class UsageLimitChainCount {
  private links = 0
  private hops = 0
  private late: number
  private lateRun: boolean
  private currentLate: boolean

  constructor(item: JournalStatusItem['item'] | null, limit?: AgentSessionUsageLimit) {
    this.currentLate = this.lateRun = !!item && !!limit && refusedLate(item, limit)
    this.late = Number(this.lateRun)
  }

  /** False once the walk has seen enough: late refusals are bounded too. */
  get open(): boolean {
    return (
      this.links < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
      this.late < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
      this.hops < USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ** 2
    )
  }

  /** The turn the walk just left answered `previous`, which ended on `limit`. */
  add(previous: JournalStatusItem['item'], limit: AgentSessionUsageLimit): void {
    this.hops++
    this.links += Number(!this.currentLate)
    this.currentLate = refusedLate(previous, limit)
    this.lateRun &&= this.currentLate
    this.late += Number(this.lateRun)
  }

  /** A continued cut always reads as one: chain 0 stands for a limit no continue has answered. */
  facts(): { chain: number; lateRefusals?: number } {
    return {
      chain: this.links || Math.min(this.hops, 1),
      ...(this.late > 0 && { lateRefusals: this.late })
    }
  }
}

/** The tries a cut has used: what the sweep counted itself plus what the journal shows since. A move
 *  to another account leaves the old account's late refusals behind. */
export function usageLimitTries(
  cut: HostUsageLimitCut,
  tracked: UsageLimitTrackedAttempt | undefined,
  moved: () => boolean
): UsageLimitTrackedAttempt | undefined {
  if (!tracked && !cut.unsentAt && !cut.lateRefusals) {
    return undefined
  }
  const identity = attemptIdentity(cut)
  const own = tracked?.identity === identity && !tracked.fromJournal ? tracked : undefined
  const unsent = (cut.unsentAt ?? []).filter((at) => at > (own?.at ?? -Infinity))
  const late = own || !cut.lateRefusals || moved() ? 0 : cut.lateRefusals
  if (unsent.length + late === 0) {
    return own
  }
  return {
    ...own,
    identity,
    count: (own?.count ?? 0) + unsent.length + late,
    at: Math.max(own?.at ?? 0, late ? (cut.turnEndedAt ?? 0) : 0, ...unsent),
    ...(own ? {} : { fromJournal: true as const })
  }
}

/** Hook: the sweep's count for a cut, kept where its send and every later reader look for it. */
export function trackUsageLimitTries(
  attempts: Map<string, UsageLimitTrackedAttempt>,
  id: string,
  cut: HostUsageLimitCut | null,
  holds: { isSwitchedMove: (id: string, cut: HostUsageLimitCut) => boolean }
): UsageLimitTrackedAttempt | undefined {
  const tracked = attempts.get(id)
  const tries = cut ? usageLimitTries(cut, tracked, () => holds.isSwitchedMove(id, cut)) : tracked
  if (tries) {
    attempts.set(id, tries)
  } else {
    attempts.delete(id)
  }
  return tries
}
