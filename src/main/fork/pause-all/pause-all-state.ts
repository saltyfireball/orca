// Pause all (BAD-685, FORK.md "Pause all"): the persisted switch, `fork-pause-all.json` in the
// app's data folder (mode 0600, written atomically). A file that exists but cannot be read or
// parsed is ENGAGED, so a damaged switch never lets work through.
//
// Gates read the switch from memory (BAD-1643). Each runtime loads it once at start
// (`installForkPauseAllState`; gates read engaged until that read lands), then a watch of the data
// folder and a 1 s backstop reread (pause-all-state-watch.ts) pick up another process's change; a
// write here takes effect in memory at once and reaches the file through one ordered queue.
//
// Only `writeForkPauseAll(false)` releases it (BAD-1445). Once the switch is read or set engaged,
// this process keeps it in a latch, and a second file (`fork-stop-latch.json`, written before the
// switch and removed after it) keeps it over a restart. When the switch file is missing, or says
// off, while the latch or that marker says engaged, the switch is written back and logged, so a
// process that moves or deletes the file does not release it. A missing file is "not paused"
// only when nothing engaged the switch. Not a sandbox: a process of the same user that removes
// both files while the app is down, or edits the app's stores, still gets through.
import { randomUUID } from 'node:crypto'
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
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
import { startPauseAllWatch, type PauseAllWatch } from './pause-all-state-watch'
import { loadForkPauseAllHeldMailMarker } from './pause-all-held-mail-marker'
import { loadForkPauseAllHeldNotes } from './pause-all-held-notes'

export { PAUSE_ALL_LATCH_FILE_NAME, PAUSE_ALL_STATE_FILE_NAME }

/** BAD-2313: with no full path the files would land in the folder the process was started in. */
function dataFile(name: string): string {
  const folder = getAppEnvironment().getPath('userData')
  if (!isAbsolute(folder)) {
    throw new Error(`Pause all has no data folder to keep ${name} in (got "${folder}").`)
  }
  return join(folder, name)
}

export function pauseAllStatePath(): string {
  return dataFile(PAUSE_ALL_STATE_FILE_NAME)
}

function pauseAllLatchPath(): string {
  return dataFile(PAUSE_ALL_LATCH_FILE_NAME)
}

/** What gates read. Starts off: a process that never installs the switch has no gated work running. */
let current: ForkPauseAllState = PAUSE_ALL_OFF
/** The engaged state this process has seen; only a release clears it. */
let latch: ForkPauseAllState | null = null
/** The restart marker is read once per process: after that only this process writes it. */
let markerRead = false
/** The first read has not landed yet: gates read engaged. */
let loading = false
/** The folder watch failed: gates read engaged until a reread succeeds. */
let blind = false
/** Bumped by every write, so a reread that started before it does not overwrite it. */
let generation = 0
/** Every file read and write, in order: a reread never sees a write half done. */
let queue: Promise<void> = Promise.resolve()
let rereading: Promise<void> | null = null
let rereadAgain = false
let installed: Promise<void> | null = null
let watch: PauseAllWatch | null = null

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task)
  queue = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, text, { mode: 0o600 })
  try {
    await chmod(temp, 0o600)
  } catch {
    // Best effort on file systems without modes.
  }
  await rename(temp, path)
}

type FileRead = { text: string } | 'missing' | 'unreadable'

async function readText(path: string): Promise<FileRead> {
  try {
    return { text: await readFile(path, 'utf8') }
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'unreadable'
  }
}

/** The marker's engaged state, or null when there is none. A marker that cannot be read counts as engaged. */
async function readMarker(): Promise<ForkPauseAllState | null> {
  const read = await readText(pauseAllLatchPath())
  if (read === 'missing') {
    return null
  }
  if (read === 'unreadable') {
    return PAUSE_ALL_CORRUPT
  }
  const state = parsePauseAll(read.text)
  return state.engaged ? state : null
}

/** A switch engaged before the marker existed (an older build, or a lost marker) gets one, once per process. */
async function keepMarker(state: ForkPauseAllState, seen: number): Promise<void> {
  if (markerRead) {
    return
  }
  markerRead = true
  if ((await readMarker()) || seen !== generation) {
    return
  }
  try {
    await writeAtomic(pauseAllLatchPath(), serializePauseAll(state))
  } catch (error) {
    console.warn('[fork-pause-all] could not write the restart marker', error)
  }
}

/** The switch file is gone or says off. Engaged only when this process or the marker says so; then the file is written back. */
async function missingSwitch(path: string, seen: number): Promise<ForkPauseAllState | null> {
  if (!markerRead) {
    markerRead = true
    const marker = await readMarker()
    if (seen !== generation) {
      return null
    }
    latch = latch ?? marker
  }
  if (!latch) {
    return PAUSE_ALL_OFF
  }
  const held = latch
  if (!held.corrupt) {
    try {
      await writeAtomic(pauseAllLatchPath(), serializePauseAll(held))
      await writeAtomic(path, serializePauseAll(held))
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
  return held
}

/** The switch as the files say now, or null when a write here landed meanwhile (its state stands). */
async function readSwitch(seen: number): Promise<ForkPauseAllState | null> {
  const path = pauseAllStatePath()
  const read = await readText(path)
  if (seen !== generation) {
    return null
  }
  if (read === 'unreadable') {
    return PAUSE_ALL_CORRUPT
  }
  const state = read === 'missing' ? PAUSE_ALL_OFF : parsePauseAll(read.text)
  if (!state.engaged) {
    // Only a release writes the switch off, and it removes the file: a file that says off was
    // written by someone else.
    return missingSwitch(path, seen)
  }
  if (!state.corrupt) {
    latch = state
    await keepMarker(state, seen)
  }
  return state
}

/** Reads the files again; a call while one runs is folded into one more read after it. */
export function refreshForkPauseAll(): Promise<void> {
  if (rereading) {
    rereadAgain = true
    return rereading
  }
  // Taken now, not when the queue reaches it: a write in between wins.
  const seen = generation
  const run = enqueue(async () => {
    let state: ForkPauseAllState | null
    try {
      state = await readSwitch(seen)
    } catch {
      // No data folder to look in: the switch cannot be read.
      state = seen === generation ? PAUSE_ALL_CORRUPT : null
    }
    if (state && seen === generation) {
      current = state
    }
    blind = false
    watch?.heal()
  })
  rereading = run.finally(() => {
    rereading = null
    if (rereadAgain) {
      rereadAgain = false
      void refreshForkPauseAll()
    }
  })
  return rereading
}

/**
 * Loads the switch and keeps it current: once per process, at each runtime's start (the desktop's
 * `installForkReady`, the backend's and orcad's runtime activation). Gates read engaged until it
 * resolves. Also reads the held launch note and the held mail marker, so a restored chat and the
 * start's release see them.
 */
export function installForkPauseAllState(): Promise<void> {
  if (!hasAppEnvironment()) {
    return Promise.resolve()
  }
  if (installed) {
    return installed
  }
  loading = true
  const notes = Promise.all([loadForkPauseAllHeldNotes(), loadForkPauseAllHeldMailMarker()])
  const read = refreshForkPauseAll().finally(() => {
    loading = false
    watch = startPauseAllWatch(getAppEnvironment().getPath('userData'), {
      changed: () => void refreshForkPauseAll(),
      failed: () => {
        blind = true
      }
    })
  })
  installed = Promise.all([read, notes]).then(() => undefined)
  return installed
}

const listeners = new Set<(state: ForkPauseAllState) => void>()

/** The current switch. Never throws: any failure other than "no file" reads as engaged. */
export function readForkPauseAll(): ForkPauseAllState {
  // A process that never installed its app environment has no data folder and no gated feature
  // running (unit tests, tooling); the switch cannot be engaged there.
  if (!hasAppEnvironment()) {
    return PAUSE_ALL_OFF
  }
  if ((loading || blind) && !(current.engaged && !current.corrupt)) {
    return PAUSE_ALL_CORRUPT
  }
  return current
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

/**
 * Engages or releases the switch. Gates and listeners see it at once; it resolves once the files
 * are written. Releasing removes the file, which also clears a corrupt one. A release the files
 * refuse is undone (the switch stays engaged) and rejects.
 */
export async function writeForkPauseAll(
  engaged: boolean,
  options: { by: string; note?: string | null; now?: number }
): Promise<ForkPauseAllState> {
  const path = pauseAllStatePath()
  const latchPath = pauseAllLatchPath()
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
  }
  const before = { current, latch }
  generation += 1
  const written = generation
  current = next
  latch = engaged ? next : null
  markerRead = true
  for (const listener of listeners) {
    try {
      listener(next)
    } catch (error) {
      console.warn('[fork-pause-all] a listener failed', error)
    }
  }
  try {
    await enqueue(async () => {
      if (engaged) {
        // The marker first: a crash between the two writes leaves the switch engaged at the next start.
        await writeAtomic(latchPath, serializePauseAll(next))
        await writeAtomic(path, serializePauseAll(next))
      } else {
        // The switch first, then the marker: a crash between them reads engaged (fail closed).
        await rm(path, { force: true })
        await rm(latchPath, { force: true })
      }
    })
  } catch (error) {
    if (!engaged && generation === written) {
      current = before.current
      latch = before.latch
    }
    throw error
  }
  return next
}

/** Tests: forget everything this process holds, as a restart does. */
export function resetForkPauseAllCacheForTests(): void {
  watch?.stop()
  watch = null
  installed = null
  current = PAUSE_ALL_OFF
  latch = null
  markerRead = false
  loading = false
  blind = false
  generation += 1
  rereadAgain = false
  listeners.clear()
}
