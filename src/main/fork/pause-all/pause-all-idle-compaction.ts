// Pause all over upstream's idle compaction (BAD-1546, FORK.md "Pause all"). Upstream compacts a long
// idle Claude chat before its one-hour prompt cache expires, starting a stopped agent to do it; while
// the switch is engaged (or unreadable) the compaction is skipped, and logged for the chat. It is not
// caught up: the next idle period after resume-all compacts as upstream does, and the turn after the
// pause starts cache-cold (BAD-523's cue shows it).
import { forkPauseAllRefusal } from './pause-all-state'

/** True while paused: the due compaction is skipped, and `log` gets one line saying why. */
export function forkPauseAllHoldsIdleCompaction(log: (message: string) => void): boolean {
  const reason = forkPauseAllRefusal()
  if (reason === null) {
    return false
  }
  log(`idle compaction skipped under Pause all: ${reason}`)
  return true
}
