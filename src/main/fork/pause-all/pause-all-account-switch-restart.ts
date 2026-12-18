// Pause all over upstream's automatic account switching (BAD-1670, FORK.md "Pause all"). With
// automatic account switching on, upstream restarts a terminal agent stopped by its own usage limit
// on the next account and gives it a continue prompt (since v1.4.313 other idle terminals of the
// spent account are not moved). While the switch is engaged (or unreadable) each such restart is
// held instead, one per pane, and released once at resume-all. In memory: a restart while paused
// drops the holds, and the panes stay on their spent account for the owner.
import { forkPauseAllRefusal, onForkPauseAllChanged } from './pause-all-state'

const held = new Map<string, () => void>()
let unsubscribe: (() => void) | null = null

function releaseAll(): void {
  const releases = [...held.values()]
  held.clear()
  unsubscribe?.()
  unsubscribe = null
  for (const release of releases) {
    try {
      release()
    } catch (error) {
      console.warn('[fork-pause-all] a held account-switch restart failed at release', error)
    }
  }
}

/** True while paused: the pane is not restarted, and `release` runs once at resume-all (the latest
 *  hold of a pane replaces an earlier one). */
export function forkPauseAllHoldsAccountSwitchRestart(
  paneKey: string,
  release: () => void
): boolean {
  const reason = forkPauseAllRefusal()
  if (reason === null) {
    return false
  }
  held.set(paneKey, release)
  unsubscribe ??= onForkPauseAllChanged((state) => {
    if (!state.engaged) {
      releaseAll()
    }
  })
  console.info('[fork-pause-all] an automatic account-switch restart is held', { paneKey, reason })
  return true
}

/** For `orca pause-status`: the terminal restarts waiting for resume-all. */
export function forkPauseAllHeldAccountSwitchRestarts(): number {
  return held.size
}

/** Tests: forget the holds, as a restart does. */
export function resetForkPauseAllAccountSwitchRestartsForTests(): void {
  held.clear()
  unsubscribe?.()
  unsubscribe = null
}
