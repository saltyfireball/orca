// Branch clashes (FORK.md, SLRM-2394): the desktop's poll loop. The timer looks at the setting every
// TICK_MS; a check runs once its interval has passed since the last one. No Electron here, so a test
// drives the same loop the app runs (BAD-1418).
import { readForkBranchClashConfig } from '../../../shared/fork/branch-clashes'
import { clearForkClashes, forkClashesLatest } from './branch-clashes-state'

/** The first check waits for start-up work to settle. */
export const FIRST_CHECK_DELAY_MS = 30_000
/** How often the timer looks at the setting; a check runs only once its interval has passed. */
export const TICK_MS = 30_000

export type ForkClashPoll = {
  readSettings: () => unknown
  /** Runs one full check; errors are its own to report. */
  check: () => Promise<void>
  now: () => number
}

/** One tick of the loop; returns the check it started, if any. */
export function createForkClashTick(poll: ForkClashPoll): () => Promise<void> | null {
  const startedAt = poll.now()
  let lastCheckAt = 0
  return () => {
    const config = readForkBranchClashConfig(poll.readSettings())
    if (!config.enabled) {
      clearForkClashes()
      return null
    }
    const now = poll.now()
    const latest = forkClashesLatest()
    const last = Math.max(lastCheckAt, latest?.scannedAt ?? 0)
    if (now - startedAt < FIRST_CHECK_DELAY_MS || now - last < config.intervalMinutes * 60_000) {
      return null
    }
    lastCheckAt = now
    return poll.check()
  }
}
