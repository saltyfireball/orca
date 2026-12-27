// Fork hooks for bot-look-around-runner.ts. That upstream file sits at max-lines, so the fork's
// lines there are one call each (BAD-1640), and four of its own imports come through here:
// - pause all (BAD-818, FORK.md "Pause all"): a due slot is recorded as skipped with the reason and
//   used up, never caught up, and a look admitted earlier may not start while the switch is on;
// - a failed look records why (BAD-838).
import type { Bot } from '../../../shared/bot-types'
import type { BotTurnEnd } from '../../bots/runs/bot-run-turn-watch'
import { beginRun, type BotLookState } from '../../bots/look-around/bot-look-around-state'
import {
  forkPauseAllSkipsScheduledRun,
  recordPauseAllSkips
} from '../pause-all/pause-all-background-runs'
import { forkBackgroundRunFailure } from './background-run-failure-reason'

export { lookAroundPrompt } from '../../bots/look-around/bot-look-around-prompt'
export { lookAroundDueAt } from '../../bots/look-around/bot-look-around-schedule'
export { UnsettledBotSessions } from '../../bots/chats/bot-unsettled-sessions'
export type { BotLookAroundRunnerDeps } from '../../bots/look-around/bot-look-around-runner-deps'

type Ended = BotTurnEnd | 'timed_out'

/** While pause all is on, each due slot is recorded as skipped; true when they were. */
export function forkSkippedLooks(
  due: readonly { bot: Bot }[],
  now: number,
  change: (botId: string, next: (state: BotLookState) => BotLookState) => void
): boolean {
  const reason = due.length > 0 ? forkPauseAllSkipsScheduledRun() : null
  if (reason === null) {
    return false
  }
  recordPauseAllSkips(
    due.map(({ bot }) => bot),
    change,
    beginRun,
    { now, what: 'look', reason }
  )
  return true
}

/** The bot, or undefined while pause all holds scheduled runs. */
export function forkUnlessPaused(bot: Bot | undefined): Bot | undefined {
  return bot && forkPauseAllSkipsScheduledRun() === null ? bot : undefined
}

/** Upstream's failure, with the turn's own failure line added to an unfinished look's. */
export function forkLookFailure(
  ended: Ended,
  agent: string,
  failureOf: (ended: Ended) => string | undefined
): string | undefined {
  const failure = failureOf(ended)
  return failure === undefined || ended === 'timed_out'
    ? failure
    : forkBackgroundRunFailure(failure, ended, agent)
}
