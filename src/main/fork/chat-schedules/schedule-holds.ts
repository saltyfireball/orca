// BAD-2314: how long a chat's pending schedule holds an update or the idle stop. The restart
// guard's own waits time themselves (restart-guard-machine.ts) with the same limit.
import type { ForkPendingSchedule } from './pending-schedule'

export const FORK_SCHEDULE_UPDATE_HOLD_MS = 60 * 60_000
export const FORK_SCHEDULE_IDLE_HOLD_MS = 24 * 60 * 60_000
/** An update nobody has asked about for this long is no longer waiting. */
const STALE_MS = 24 * 60 * 60_000

let waiting: { since: number; lastAsked: number } | null = null

/** An automatic update asked whether it may restart; the first ask starts its wait. */
export function forkUpdateAsked(now: number): void {
  waiting =
    waiting && now - waiting.lastAsked <= STALE_MS
      ? { ...waiting, lastAsked: now }
      : { since: now, lastAsked: now }
}

function updateWaitedOut(now: number): boolean {
  return (
    waiting !== null &&
    now - waiting.lastAsked <= STALE_MS &&
    now - waiting.since >= FORK_SCHEDULE_UPDATE_HOLD_MS
  )
}

type PendingSchedules = (sessionId: string, now: number) => ForkPendingSchedule[]

/** A server update's check of one chat. */
export function forkScheduleHoldsUpdate(
  adapter: { pendingSchedules?: PendingSchedules },
  sessionId: string,
  now: number
): boolean {
  if (!adapter.pendingSchedules?.(sessionId, now).length) {
    return false
  }
  forkUpdateAsked(now)
  return !updateWaitedOut(now)
}

/** Upstream holds a schedule due within the hour; a repeating one holds for a day without a turn.
 *  Neither holds once an update has waited its hour, so the sweep can free the agent for it. */
export function forkScheduleHoldsIdle(
  deps: {
    now: () => number
    awaitsSchedule?: (sessionId: string, now: number) => boolean
    pendingSchedules?: PendingSchedules
  },
  sessionId: string,
  lastActivityAt: number
): boolean {
  const now = deps.now()
  if (updateWaitedOut(now)) {
    return false
  }
  return (
    deps.awaitsSchedule?.(sessionId, now) === true ||
    (now - lastActivityAt < FORK_SCHEDULE_IDLE_HOLD_MS &&
      !!deps.pendingSchedules?.(sessionId, now).some(({ kind }) => kind === 'recurring'))
  )
}

export function resetForkScheduleUpdateWaitForTests(): void {
  waiting = null
}
