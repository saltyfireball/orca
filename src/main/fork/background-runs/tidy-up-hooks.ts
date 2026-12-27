// Fork hooks for bot-memory-tidy-up-runner.ts. That upstream file sits at max-lines, so the fork's
// pause-all skip of the night's run (BAD-818, FORK.md "Pause all") is one call there (BAD-1640), and four of
// its own imports come through here. The night is recorded as skipped with the reason and used
// up, never caught up, and a run admitted earlier may not start while the switch is on.
import type { Bot } from '../../../shared/bot-types'
import { beginTidyUp, type BotTidyUpState } from '../../bots/soul-memory/bot-memory-tidy-up'
import {
  forkPauseAllSkipsScheduledRun,
  recordPauseAllSkips
} from '../pause-all/pause-all-background-runs'

export { prepareTidyUpFormat } from '../../bots/soul-memory/bot-memory-tidy-up-format'
export type { BotTidyUpRunnerDeps } from '../../bots/soul-memory/bot-memory-tidy-up-runner-deps'
export { readTidyUpHome } from '../../bots/soul-memory/bot-memory-tidy-up-home-reads'
export { UnsettledBotSessions } from '../../bots/chats/bot-unsettled-sessions'

/** While pause all is on, each bot due now is recorded as skipped; true when the switch is on. */
export function forkSkippedTidyUps(
  due: () => readonly Bot[],
  now: number,
  change: (botId: string, next: (state: BotTidyUpState) => BotTidyUpState) => void
): boolean {
  const reason = forkPauseAllSkipsScheduledRun()
  if (reason === null) {
    return false
  }
  // Each skipped run takes its bot's scheduled slot, so the night is used up (upstream v1.4.313).
  for (const bot of due()) {
    const begin = (state: BotTidyUpState, sessionId: string, at: number) =>
      beginTidyUp(state, sessionId, at, bot)
    recordPauseAllSkips([bot], change, begin, { now, what: 'tidy-up', reason })
  }
  return true
}

/** The bots as they are now, or none while pause all holds scheduled runs (read first). */
export function forkUnpausedBots(bots: () => readonly Bot[]): readonly Bot[] {
  return forkPauseAllSkipsScheduledRun() === null ? bots() : []
}
