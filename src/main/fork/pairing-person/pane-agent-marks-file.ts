// BAD-1871 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the
// marks are kept in the app's data folder too, so a pane that survives a restart (its process held
// by the terminal daemon) is registered again with its mark and with what the agent left running.
// Keep electron out of this file: orcad loads it.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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

function isRecord(value: unknown): value is PaneMarkRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { by, chat, since, held } = value as PaneMarkRecord
  const procs = held?.procs
  return (
    (by === undefined || typeof by === 'string') &&
    isChat(chat) &&
    (since === undefined || (typeof since === 'number' && Number.isFinite(since))) &&
    (held === undefined ||
      (typeof held.by === 'string' &&
        isChat(held.chat) &&
        Array.isArray(procs) &&
        procs.every(
          (p) =>
            Number.isInteger(p?.pid) &&
            typeof p?.started === 'string' &&
            (p.by === undefined || typeof p.by === 'string') &&
            isChat(p.chat)
        )))
  )
}

/** The kept marks; none when the file is missing or unreadable. */
export async function forkLoadPaneMarks(): Promise<PaneMarkRecords> {
  const file = marksFile()
  const raw = file ? await readFile(file, 'utf8').catch(() => null) : null
  if (!raw) {
    return {}
  }
  try {
    const panes = (JSON.parse(raw) as { panes?: unknown }).panes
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

/** Writes the marks (in order, replacing the file whole); resolves once this write is on disk. */
export function forkSavePaneMarks(records: PaneMarkRecords): Promise<void> {
  const file = marksFile()
  if (!file) {
    return writing
  }
  const body = `${JSON.stringify({ version: 1, panes: records })}\n`
  writing = writing
    .then(async () => {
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
