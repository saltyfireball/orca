// Pause all over upstream's worker auto-continue (BAD-1687, FORK.md "Pause all"). When an Antigravity
// worker's turn fails with the NOT_FOUND warning, upstream sends its chat one continue turn per
// Dispatch (`trusted-local:worker-auto-continue`). While the switch is engaged (or unreadable) that
// continue waits here, once per Dispatch, and the worker's row says so. At resume-all upstream's
// continue is asked once more with its own checks (the Dispatch still open, the worker not moved on);
// when it does not go, the row says the worker waits for its coordinator. In memory: a restart while
// paused drops the hold, and the worker waits for its coordinator.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { forkPauseAllHoldsWorkerWake } from './pause-all-worker-wakes'

export const FORK_PAUSE_ALL_AUTO_CONTINUE_NOTE =
  'Pause all holds the automatic continue after this turn failed with NOT_FOUND; it is sent once at resume-all.'
export const FORK_PAUSE_ALL_AUTO_CONTINUE_DROPPED_NOTE =
  'Pause all held the automatic continue after a NOT_FOUND turn, and at resume-all it was not sent: the worker waits for its coordinator.'

const SENT = new Set(['continued', 'already-continued-this-turn'])

function noteRow(db: OrchestrationDb, dispatchId: string, note: string): void {
  try {
    db.workerProgress.recordWorkerProgress({ dispatchId, note })
  } catch {
    // The Dispatch is no longer active: no row shows it.
  }
}

/** Hook (chat-worker-not-found-continue.ts): true while paused, just before the continue would be
 *  sent. No turn is sent, the worker's row says so, and `again` runs once at resume-all. */
export function forkPauseAllHoldsWorkerAutoContinue(
  db: OrchestrationDb,
  dispatchId: string,
  again: () => Promise<string>
): boolean {
  const held = forkPauseAllHoldsWorkerWake(`auto-continue:${dispatchId}`, () => {
    void again()
      .then((outcome) => {
        if (!SENT.has(outcome)) {
          noteRow(db, dispatchId, FORK_PAUSE_ALL_AUTO_CONTINUE_DROPPED_NOTE)
        }
      })
      .catch((error: unknown) =>
        console.warn('[fork-pause-all] a held worker auto-continue failed at resume-all', error)
      )
  })
  if (!held) {
    return false
  }
  noteRow(db, dispatchId, FORK_PAUSE_ALL_AUTO_CONTINUE_NOTE)
  console.info('[fork-pause-all] a worker auto-continue is held', { dispatchId })
  return true
}
