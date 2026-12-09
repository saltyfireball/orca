// Pause all (BAD-1643): what keeps a runtime's in-memory switch current with the files another
// process may write (the desktop's main and backend processes share the data folder). A watch of
// the folder rereads on a change to the switch or its marker; a 1 s backstop rereads anyway,
// because a watch can drop or coalesce events (sleep, a recreated folder). A failed watch tells
// the switch to read engaged until a reread succeeds, which starts a new watch.
import { watch, type FSWatcher } from 'node:fs'
import {
  PAUSE_ALL_LATCH_FILE_NAME,
  PAUSE_ALL_STATE_FILE_NAME
} from '../../../shared/fork/pause-all-files'

export const PAUSE_ALL_BACKSTOP_MS = 1_000

export type PauseAllWatch = {
  /** After a reread succeeded: starts a new watch when the last one failed. */
  heal: () => void
  stop: () => void
}

export function startPauseAllWatch(
  folder: string,
  on: { changed: () => void; failed: () => void },
  backstopMs = PAUSE_ALL_BACKSTOP_MS
): PauseAllWatch {
  let watcher: FSWatcher | null = null
  let timer: NodeJS.Timeout | null = null
  let stopped = false

  let warned = false
  const fail = (error: unknown): void => {
    if (!warned) {
      warned = true
      console.warn(
        '[fork-pause-all] the data folder watch failed; Pause all reads engaged until the switch is read again, then the 1 s reread keeps it current',
        error
      )
    }
    watcher?.close()
    watcher = null
    on.failed()
  }
  // `retry`: a new watch after a reread. Its failure leaves the backstop to it (a host out of
  // watches would otherwise read engaged for good).
  const open = (retry: boolean): void => {
    try {
      watcher = watch(folder, { persistent: false }, (_event, name) => {
        const file = name?.toString()
        if (!file || file === PAUSE_ALL_STATE_FILE_NAME || file === PAUSE_ALL_LATCH_FILE_NAME) {
          on.changed()
        }
      })
      watcher.on('error', fail)
      warned = false
    } catch (error) {
      if (retry) {
        watcher = null
      } else {
        fail(error)
      }
    }
  }
  // A chain of one-shot timers: one reread at a time, never a backlog.
  const tick = (): void => {
    timer = setTimeout(() => {
      if (!stopped) {
        on.changed()
        tick()
      }
    }, backstopMs)
    timer.unref()
  }
  open(false)
  tick()
  return {
    heal: () => {
      if (!stopped && !watcher) {
        open(true)
      }
    },
    stop: () => {
      stopped = true
      watcher?.close()
      watcher = null
      if (timer) {
        clearTimeout(timer)
      }
    }
  }
}
