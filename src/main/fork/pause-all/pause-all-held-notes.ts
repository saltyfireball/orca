// The chats whose worker launch the pause-all switch holds (BAD-818): the note on disk and what it
// keeps. Upstream fails any message an earlier process left unsent, unless a person wrote it, when
// the chat is next opened: a held worker's Task text is one. So each opening of a held chat keeps
// its unsent text (pause-all-open-before-unsent.ts), and so does the one its start makes.
//
// The set lives in memory (BAD-1643): the note is read once at the runtime's start, with the
// switch (`installForkPauseAllStartup`), before any chat is restored, and each change is written
// after it through one ordered queue.
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

export const PAUSE_ALL_HELD_LAUNCHES_FILE_NAME = 'fork-pause-all-held-launches.json'
const MAX_HELD = 500

function notePath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), PAUSE_ALL_HELD_LAUNCHES_FILE_NAME)
    : null
}

const held = new Set<string>()
let loaded: Promise<void> | null = null
let saving: Promise<void> = Promise.resolve()
/** Bumped by a reset: a load that lands after one adds nothing. */
let resets = 0
/** Launches released a moment ago (since when): their start still has to open the chat. */
const starting = new Map<string, number>()
const STARTING_MS = 5 * 60_000

/** Reads the note into memory, once; ids noted before it lands are kept beside it. */
export function loadForkPauseAllHeldNotes(): Promise<void> {
  loaded ??= (async () => {
    const path = notePath()
    if (!path) {
      return
    }
    const mine = resets
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
      if (mine !== resets) {
        return
      }
      const sessions = (parsed as { sessions?: unknown })?.sessions
      if (Array.isArray(sessions)) {
        for (const id of sessions.slice(0, MAX_HELD)) {
          if (typeof id === 'string' && id.length > 0 && held.size < MAX_HELD) {
            held.add(id)
          }
        }
      }
    } catch {
      // No note, or a damaged one: nothing was held that a restart must wake.
    }
  })()
  return loaded
}

/** The held chats; a caller that changes the set saves it with `writeForkPauseAllHeldNotes`. */
export function readForkPauseAllHeldNotes(): Set<string> {
  return held
}

/** Saves the set as it is now, after any earlier save. Resolves once written; never rejects. */
export function writeForkPauseAllHeldNotes(next: Set<string>): Promise<void> {
  const path = notePath()
  if (!path) {
    return saving
  }
  const sessions = [...next]
  saving = saving.then(async () => {
    try {
      if (sessions.length === 0) {
        await rm(path, { force: true })
        return
      }
      const temp = `${path}.${randomUUID()}.tmp`
      await writeFile(temp, JSON.stringify({ version: 1, sessions }), { mode: 0o600 })
      await rename(temp, path)
    } catch (error) {
      console.warn('[fork-pause-all] noting a held worker launch failed', error)
    }
  })
  return saving
}

/** The queue held this chat worker's launch for the switch. */
export function noteForkPauseAllHeldLaunch(sessionId: string): void {
  if (!held.has(sessionId) && held.size < MAX_HELD) {
    held.add(sessionId)
    void writeForkPauseAllHeldNotes(held)
  }
}

/** This chat's launch started, or was cancelled (its unsent text is then not kept): a restart no
 *  longer wakes it. */
export function forgetForkPauseAllHeldLaunch(sessionId: string, cancelled = false): void {
  if (held.delete(sessionId)) {
    if (!cancelled) {
      starting.set(sessionId, Date.now())
    }
    void writeForkPauseAllHeldNotes(held)
  }
}

/** Hook (chat open): whether this opening keeps the chat's unsent text. */
export function forkPauseAllKeepsHeldText(sessionId: string): boolean {
  if (held.has(sessionId)) {
    return true
  }
  const since = starting.get(sessionId)
  starting.delete(sessionId)
  return since !== undefined && Date.now() - since < STARTING_MS
}

/** Held launches not yet started, for `orca pause-status`. */
export function forkPauseAllHeldLaunchSessions(): readonly string[] {
  return [...held]
}

/** Tests: resolves once every queued write has landed. */
export function forkPauseAllHeldNotesSaved(): Promise<void> {
  return saving
}

/** Tests: forget what this process holds, as a restart does; `loadForkPauseAllHeldNotes` reads the note again. */
export function resetForkPauseAllHeldNotesForTests(): void {
  held.clear()
  loaded = null
  resets += 1
  starting.clear()
}
