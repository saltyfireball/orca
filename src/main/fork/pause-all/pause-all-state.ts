// Pause all (BAD-685, FORK.md "Pause all"): the persisted switch, `fork-pause-all.json` in the
// app's data folder (mode 0600, written atomically). A file that exists but cannot be read or
// parsed is ENGAGED, so a damaged switch never lets work through. Read synchronously by every
// gate, cached by the file's mtime and size.
//
// Only `writeForkPauseAll(false)` releases it (BAD-1445). Once the switch is read or set engaged,
// this process keeps it in a latch, and a second file (`fork-stop-latch.json`, written before the
// switch and removed after it) keeps it over a restart. When the switch file is missing, or says
// off, while the latch or that marker says engaged, the switch is written back and logged, so a
// process that moves or deletes the file does not release it. A missing file is "not paused"
// only when nothing engaged the switch. Not a sandbox: a process of the same user that removes
// both files while the app is down, or edits the app's stores, still gets through.
import { randomUUID } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  PAUSE_ALL_CORRUPT,
  PAUSE_ALL_OFF,
  parsePauseAll,
  pauseAllRefusal,
  serializePauseAll,
  type ForkPauseAllState
} from '../../../shared/fork/pause-all'
import {
  PAUSE_ALL_LATCH_FILE_NAME,
  PAUSE_ALL_STATE_FILE_NAME
} from '../../../shared/fork/pause-all-files'

export { PAUSE_ALL_LATCH_FILE_NAME, PAUSE_ALL_STATE_FILE_NAME }

export function pauseAllStatePath(): string {
  return join(getAppEnvironment().getPath('userData'), PAUSE_ALL_STATE_FILE_NAME)
}

function pauseAllLatchPath(): string {
  return join(getAppEnvironment().getPath('userData'), PAUSE_ALL_LATCH_FILE_NAME)
}

let cache: { path: string; key: string; state: ForkPauseAllState } | null = null
/** The engaged state this process has seen; only a release clears it. */
let latch: ForkPauseAllState | null = null
/** The restart marker is read once per process: after that only this process writes it. */
let markerRead = false

function writeAtomic(path: string, text: string): void {
  const temp = `${path}.${randomUUID()}.tmp`
  writeFileSync(temp, text, { mode: 0o600 })
  try {
    chmodSync(temp, 0o600)
  } catch {
    // Best effort on file systems without modes.
  }
  renameSync(temp, path)
}

/** The marker's engaged state, or null when there is none. A marker that cannot be read counts as engaged. */
function readMarker(): ForkPauseAllState | null {
  let text: string
  try {
    text = readFileSync(pauseAllLatchPath(), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : PAUSE_ALL_CORRUPT
  }
  const state = parsePauseAll(text)
  return state.engaged ? state : null
}

/** A switch engaged before the marker existed (an older build, or a lost marker) gets one, once per process. */
function keepMarker(state: ForkPauseAllState): void {
  if (markerRead) {
    return
  }
  markerRead = true
  if (readMarker()) {
    return
  }
  try {
    writeAtomic(pauseAllLatchPath(), serializePauseAll(state))
  } catch (error) {
    console.warn('[fork-pause-all] could not write the restart marker', error)
  }
}

/** The switch file is gone or says off. Engaged only when this process or the marker says so; then the file is written back. */
function missingSwitch(path: string): ForkPauseAllState {
  if (!markerRead) {
    markerRead = true
    latch = latch ?? readMarker()
  }
  if (!latch) {
    return PAUSE_ALL_OFF
  }
  if (!latch.corrupt) {
    try {
      writeAtomic(pauseAllLatchPath(), serializePauseAll(latch))
      writeAtomic(path, serializePauseAll(latch))
      console.warn(
        '[fork-pause-all] the switch file was moved, deleted or set off outside resume-all; it was written back and Pause all stays engaged'
      )
    } catch (error) {
      console.warn(
        '[fork-pause-all] the switch file is missing and could not be written back',
        error
      )
    }
  }
  return latch
}

const listeners = new Set<(state: ForkPauseAllState) => void>()

/** The current switch. Never throws: any failure other than "no file" reads as engaged. */
export function readForkPauseAll(): ForkPauseAllState {
  // A process that never installed its app environment has no data folder and no gated feature
  // running (unit tests, tooling); the switch cannot be engaged there.
  if (!hasAppEnvironment()) {
    return PAUSE_ALL_OFF
  }
  let path: string
  try {
    path = pauseAllStatePath()
  } catch {
    // No data folder to look in: the switch cannot be read.
    return PAUSE_ALL_CORRUPT
  }
  try {
    const stat = statSync(path)
    const key = `${stat.mtimeMs}:${stat.size}`
    if (cache && cache.path === path && cache.key === key) {
      return cache.state
    }
    const state = parsePauseAll(readFileSync(path, 'utf8'))
    if (!state.engaged) {
      // Only a release writes the switch off, and it removes the file: a file that says off was
      // written by someone else.
      cache = null
      return missingSwitch(path)
    }
    if (!state.corrupt) {
      latch = state
      keepMarker(state)
    }
    cache = { path, key, state }
    return state
  } catch (error) {
    cache = null
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? missingSwitch(path)
      : PAUSE_ALL_CORRUPT
  }
}

export function isForkPauseAllEngaged(): boolean {
  return readForkPauseAll().engaged
}

/** The reason a gate gives when it skips work, or null when nothing is paused. */
export function forkPauseAllRefusal(): string | null {
  const state = readForkPauseAll()
  return state.engaged ? pauseAllRefusal(state) : null
}

export function onForkPauseAllChanged(listener: (state: ForkPauseAllState) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Engages or releases the switch. Releasing removes the file, which also clears a corrupt one. */
export function writeForkPauseAll(
  engaged: boolean,
  options: { by: string; note?: string | null; now?: number }
): ForkPauseAllState {
  const path = pauseAllStatePath()
  let next: ForkPauseAllState = PAUSE_ALL_OFF
  if (engaged) {
    const was = readForkPauseAll()
    // Keep the first engage time and its author when the switch is already on and readable.
    next =
      was.engaged && !was.corrupt
        ? { ...was, note: options.note ?? was.note }
        : {
            engaged: true,
            since: options.now ?? Date.now(),
            by: options.by.slice(0, 40),
            note: options.note ? options.note.slice(0, 500) : null,
            corrupt: false
          }
    // The marker first: a crash between the two writes leaves the switch engaged at the next start.
    writeAtomic(pauseAllLatchPath(), serializePauseAll(next))
    writeAtomic(path, serializePauseAll(next))
    latch = next
  } else {
    // The switch first, then the marker: a crash between them reads engaged (fail closed).
    rmSync(path, { force: true })
    rmSync(pauseAllLatchPath(), { force: true })
    latch = null
  }
  markerRead = true
  cache = null
  for (const listener of listeners) {
    try {
      listener(next)
    } catch (error) {
      console.warn('[fork-pause-all] a listener failed', error)
    }
  }
  return next
}

/** Tests: forget everything this process holds, as a restart does. */
export function resetForkPauseAllCacheForTests(): void {
  cache = null
  latch = null
  markerRead = false
  listeners.clear()
}
