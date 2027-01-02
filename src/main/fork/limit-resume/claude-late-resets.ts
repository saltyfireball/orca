// Refused automatic continues (FORK.md, BAD-2021): a Claude refusal that still names a reset already
// past. Stock drops such a reset and reads the line's clock time ("resets 12:53am") as tomorrow's,
// which parks the chat for a day. This keeps the exact reset the CLI reported.
import type { AgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'

const HOUR_MS = 60 * 60_000
const MINUTE_MS = 60_000
/** A window that reset longer ago than this can really reset at the same clock time tomorrow. */
const LATE_MS = 12 * HOUR_MS
const MAX_METERS = 16

export class ClaudeLateResets {
  /** Rejections reported after their own reset had passed, by attempt. */
  private readonly late = new WeakMap<object, Set<unknown>>()
  /** Each meter's last rejected reset in this process. The CLI reports an unchanged one only once,
   *  so a later turn refused on it has just the line's clock time. */
  private readonly reported = new Map<unknown, number>()

  note(rejections: object, meter: unknown, resetsAt: number | undefined, at: number): void {
    const late = this.late.get(rejections) ?? new Set()
    this.late.set(rejections, late)
    late.delete(meter)
    this.reported.delete(meter)
    if (resetsAt === undefined) {
      return
    }
    if (resetsAt <= at) {
      late.add(meter)
    }
    if (this.reported.size < MAX_METERS) {
      this.reported.set(meter, resetsAt)
    }
  }

  clear(meter: unknown): void {
    this.reported.delete(meter)
  }

  isLate(rejections: object, meter: unknown): boolean {
    return this.late.get(rejections)?.has(meter) === true
  }

  /** The limit with a reset read off the line put back to the reported one it repeats: the same
   *  clock time, a day (or a clock change more or less) earlier. */
  exact(limit: AgentSessionUsageLimit, at: number): AgentSessionUsageLimit {
    const { resetsAt: read } = limit
    const resets = [...this.reported.values()]
    if (read === undefined || read <= at || resets.includes(read)) {
      return limit
    }
    const reported = resets.find(
      (reset) =>
        reset <= at &&
        at - reset <= LATE_MS &&
        [23, 24, 25].some((hours) => Math.abs(read - reset - hours * HOUR_MS) <= MINUTE_MS)
    )
    return reported === undefined
      ? limit
      : {
          ...limit,
          resetsAt: reported,
          ...(limit.blockers && {
            blockers: limit.blockers.map((blocker) =>
              blocker.resetsAt === read ? { ...blocker, resetsAt: reported } : blocker
            )
          })
        }
  }
}
