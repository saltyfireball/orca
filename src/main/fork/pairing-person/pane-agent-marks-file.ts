// BAD-1871 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the
// marks are kept in the app's data folder too, so a pane that survives a restart (its process held
// by the terminal daemon) is registered again with its mark and with what the agent left running.
// Keep electron out of this file: orcad loads it.
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import type { HeldProcess } from './pane-process-snapshot'

export const PANE_AGENT_MARKS_FILE = 'fork-pane-agent-marks.json'

/** One pane: the agent whose line is the last there (`by`, marked `since` epoch ms; 0 or absent:
 *  all of the pane), and the processes an agent left running below its shell when a person's line
 *  cleared that mark or another agent typed there (`held`; each names its own agent, and `by`
 *  and `chat` beside them are of a build that kept one for all). `chat` (BAD-2107): the chat that agent is, null when it is none, absent
 *  when that is not known (a record of an earlier build). */
export type PaneMarkRecord = {
  by?: string
  chat?: string | null
  since?: number
  held?: { by: string; chat?: string | null; procs: HeldProcess[] }
  /** BAD-2277: the process the pane is rooted at. */
  shell?: HeldProcess
}
export type PaneMarkRecords = Record<string, PaneMarkRecord>

let fileSlot: string | null | undefined

/** Tests only: where the marks are kept (null: nowhere). */
export function setForkPaneMarksFile(path: string | null | undefined): void {
  fileSlot = path
}

function marksFile(): string | null {
  if (fileSlot !== undefined) {
    return fileSlot
  }
  try {
    return join(getCanonicalUserDataPath(), PANE_AGENT_MARKS_FILE)
  } catch {
    return null
  }
}

const isChat = (value: unknown): boolean =>
  value === undefined || value === null || typeof value === 'string'

const isProcess = (value: HeldProcess | undefined): boolean =>
  Number.isInteger(value?.pid) && typeof value?.started === 'string'

function isRecord(value: unknown): value is PaneMarkRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { by, chat, since, held, shell } = value as PaneMarkRecord
  const procs = held?.procs
  return (
    (by === undefined || typeof by === 'string') &&
    isChat(chat) &&
    (shell === undefined || isProcess(shell)) &&
    (since === undefined || (typeof since === 'number' && Number.isFinite(since))) &&
    (held === undefined ||
      (typeof held.by === 'string' &&
        isChat(held.chat) &&
        Array.isArray(procs) &&
        procs.every(
          (p) => isProcess(p) && (p.by === undefined || typeof p.by === 'string') && isChat(p.chat)
        )))
  )
}

/** The kept marks; none when the file is missing or unreadable. Read at once (BAD-2277), so nothing
 *  is judged or saved before they are known. */
export function forkLoadPaneMarks(): PaneMarkRecords {
  const file = marksFile()
  if (!file) {
    return {}
  }
  try {
    const panes = (JSON.parse(readFileSync(file, 'utf8')) as { panes?: unknown }).panes
    const out: PaneMarkRecords = {}
    if (typeof panes === 'object' && panes !== null) {
      for (const [ptyId, record] of Object.entries(panes)) {
        if (isRecord(record)) {
          out[ptyId] = record
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

let writing: Promise<void> = Promise.resolve()

/** Resolves once what was saved so far is on disk. */
export const forkPaneMarksOnDisk = (): Promise<void> => writing

/** Writes the marks `read` gives (in order, replacing the file whole); resolves once this write is
 *  on disk. */
export function forkSavePaneMarks(read: () => Promise<PaneMarkRecords>): Promise<void> {
  const file = marksFile()
  if (!file) {
    return writing
  }
  writing = writing
    .then(async () => {
      const body = `${JSON.stringify({ version: 1, panes: await read() })}\n`
      await mkdir(dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      await writeFile(temp, body, { mode: 0o600 })
      await rename(temp, file)
    })
    .catch((error: unknown) => {
      console.warn('[pane-marks] Could not keep the marks of panes an agent typed into', error)
    })
  return writing
}
