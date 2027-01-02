// Limit resume for terminal agents (FORK.md, BAD-2392): a resume the provider refuses past the reset
// it named. The refusal prints the same clock time ("resets 8pm"), by then past, which its readers
// take as tomorrow's. The sweep keeps the reset each resume answered; both readers ask it here.
import type { AgentTurnFailure } from '#shared/agent-status/lifecycle/main-agent-status'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { readLimitScreen, type LimitScreenRead } from '#shared/fork/limit-resume-parse'
import { claudeStopFailureFact } from '../../claude/structured/journal/claude-usage-limits'
import type { LimitResumeMemo } from './limit-resume-memos'

/** A window that reset longer ago than this can really reset at the same clock time tomorrow. */
const LATE_MS = 12 * 60 * 60_000

/** The reset a pane's last resume answered, once it has passed. */
export function passedReset(memo: LimitResumeMemo | undefined, at: number): number | undefined {
  const reset = memo?.answeredResetsAt
  return reset !== undefined && reset <= at && at - reset <= LATE_MS ? reset : undefined
}

/** True when the screen's limit, read at that reset, names that very time. */
export function screenNamesReset(
  screen: readonly string[],
  reset: number,
  timeZone?: string
): boolean {
  const then: LimitScreenRead = readLimitScreen(screen, reset, timeZone)
  return then.kind === 'limit' && then.resetsAt === reset
}

type PassedResetReader = (paneKey: string, at: number) => number | undefined
let readPassedReset: PassedResetReader = () => undefined

export function setForkPassedResetReader(reader: PassedResetReader): void {
  readPassedReset = reader
}

/** Hook: a terminal Claude's StopFailure. One that repeats the passed reset names none: tomorrow's
 *  would tell a coordinator, and the account's cooldown, to wait a day. */
export function forkTerminalStopFact(
  paneKey: string,
  failure: AgentTurnFailure | undefined,
  at: number
): AgentSessionFailureFact | null {
  const fact = claudeStopFailureFact(failure, at)
  const limit = fact?.kind === 'usageLimitReached' ? fact.usageLimit : undefined
  const passed = readPassedReset(paneKey, at)
  if (!fact || !limit?.resetsAt || limit.resetsAt <= at || passed === undefined) {
    return fact
  }
  const then = claudeStopFailureFact(failure, passed - 1)
  if (then?.kind !== 'usageLimitReached' || then.usageLimit?.resetsAt !== passed) {
    return fact
  }
  const { resetsAt: _tomorrow, blockers, ...rest } = limit
  return {
    ...fact,
    usageLimit: {
      ...rest,
      ...(blockers && { blockers: blockers.map(({ resetsAt: _same, ...blocker }) => blocker) })
    }
  }
}
