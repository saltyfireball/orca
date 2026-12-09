// Pause all over bot mail (BAD-818): the marker `fork-pause-all-held-mail.json` says this switch
// held bot mail that a start must release when the switch was released while the app was down. It
// lives in memory (BAD-1643): read once at the runtime's start with the switch
// (`installForkPauseAllStartup`), and each change is written after it through one ordered queue.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

export const PAUSE_ALL_HELD_MAIL_FILE_NAME = 'fork-pause-all-held-mail.json'

function markerPath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), PAUSE_ALL_HELD_MAIL_FILE_NAME)
    : null
}

let marked = false
let loaded: Promise<void> | null = null
let saving: Promise<void> = Promise.resolve()
/** Bumped by every change here, so a load that lands after one does not undo it. */
let changes = 0

function save(task: (path: string) => Promise<void>, failure: string): Promise<void> {
  const path = markerPath()
  if (!path) {
    return saving
  }
  saving = saving.then(() =>
    task(path).catch((error: unknown) => console.warn(`[fork-pause-all] ${failure}`, error))
  )
  return saving
}

/** Reads the marker, once per process. */
export function loadForkPauseAllHeldMailMarker(): Promise<void> {
  loaded ??= (async () => {
    const path = markerPath()
    if (!path) {
      return
    }
    const seen = changes
    const exists = await readFile(path).then(
      () => true,
      () => false
    )
    if (seen === changes) {
      marked = exists
    }
  })()
  return loaded
}

/** Whether a switch held mail a start must release; read after `loadForkPauseAllHeldMailMarker`. */
export function forkPauseAllHeldMailMarked(): boolean {
  return marked
}

/** This switch holds mail: noted once, so a start after a release while the app was down releases it. */
export function markForkPauseAllHeldMail(): void {
  if (marked || !markerPath()) {
    return
  }
  marked = true
  changes += 1
  void save(async (path) => {
    const temp = `${path}.${randomUUID()}.tmp`
    await writeFile(temp, JSON.stringify({ version: 1, at: Date.now() }), { mode: 0o600 })
    await rename(temp, path)
  }, 'noting held bot mail failed')
}

/** The held mail is released. */
export function clearForkPauseAllHeldMailMarker(): Promise<void> {
  marked = false
  changes += 1
  return save((path) => rm(path, { force: true }), 'clearing the held bot mail note failed')
}

/** Tests: forget what this process holds, as a restart does. */
export function resetForkPauseAllHeldMailMarkerForTests(): void {
  marked = false
  loaded = null
  changes += 1
}

/** Tests: resolves once every queued write has landed. */
export function forkPauseAllHeldMailMarkerSaved(): Promise<void> {
  return saving
}
