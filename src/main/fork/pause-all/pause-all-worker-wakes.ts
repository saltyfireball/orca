// Pause all over the wakes Orca gives an agent by mail (BAD-1378, FORK.md "Pause all"): a chat worker
// whose background task ended (the wake and the 30 second fallback) and a slept agent that mail
// reaches. While the switch is engaged (or unreadable) the wake waits here, once per key, and runs
// once when the switch is released. The mail itself is never held: only the wake that starts a turn.
import { isForkPauseAllEngaged, onForkPauseAllChanged } from './pause-all-state'

const held = new Map<string, () => void>()
let stopListening: (() => void) | null = null

function releaseHeld(): void {
  stopListening?.()
  stopListening = null
  const wakes = [...held.values()]
  held.clear()
  for (const wake of wakes) {
    try {
      wake()
    } catch (error) {
      console.warn('[fork-pause-all] a held agent wake failed at resume-all', error)
    }
  }
}

/** Whether the wake `key` must wait: true while the switch is engaged, with `wake` kept to run once at
 *  resume-all (a second hold of the same key replaces the first). False: go on now. */
export function forkPauseAllHoldsWorkerWake(key: string, wake: () => void): boolean {
  if (!isForkPauseAllEngaged()) {
    return false
  }
  held.set(key, wake)
  stopListening ??= onForkPauseAllChanged((state) => {
    if (!state.engaged) {
      releaseHeld()
    }
  })
  return true
}

/** Whether the wake `key` waits for resume-all. */
export function isForkPauseAllWorkerWakeHeld(key: string): boolean {
  return held.has(key)
}

/** The wakes waiting for resume-all. */
export function countForkPauseAllHeldWorkerWakes(): number {
  return held.size
}

/** Tests. */
export function resetForkPauseAllWorkerWakesForTests(): void {
  held.clear()
  stopListening?.()
  stopListening = null
}
