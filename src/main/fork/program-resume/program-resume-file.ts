// BAD-1230: what Program Resume keeps across app starts, in `fork-program-resume.json` (mode 0600,
// as the protocol asks: a saved command is as sensitive as a shell startup file). Per pane, the
// command its program last announced; per PTY, the token its first process got, so a pane the
// terminal host kept alive over a restart still verifies; and the commands a person said yes to
// (executable, a hash of the shape of its other arguments, cwd, and the file's content).
import { randomUUID } from 'node:crypto'
import { chmod, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { PROGRAM_RESUME_CONTENT_PATTERN } from './program-resume-content'
import { OSC7577_MAX_ARGV, OSC7577_TOKEN_PATTERN } from './osc7577-report'

export const PROGRAM_RESUME_FILE_NAME = 'fork-program-resume.json'
const MAX_ENTRIES = 500

function recordSchema() {
  return z.object({
    ptyId: z.string().min(1).max(512),
    pid: z.number().int().positive(),
    time: z.number().int().positive(),
    argv: z.array(z.string().max(4096)).min(1).max(OSC7577_MAX_ARGV),
    cwd: z.string().max(4096).nullable(),
    /** The app run that last saw the program alive: only an earlier run's record is offered. */
    runId: z.string().max(64),
    /** Pause all held this command's offer for the pane's shell under ptyId (BAD-1336). */
    heldByPause: z.literal(true).optional()
  })
}
export type ProgramResumeRecord = z.infer<ReturnType<typeof recordSchema>>

function trustSchema() {
  return z.object({
    executable: z.string().min(1).max(4096),
    argsSha256: z.string().regex(/^[0-9a-f]{64}$/),
    cwd: z.string().max(4096).nullable(),
    content: z.string().regex(PROGRAM_RESUME_CONTENT_PATTERN).optional()
  })
}

function fileSchema() {
  return z.object({
    version: z.literal(1),
    records: z.record(z.string().max(1024), recordSchema()),
    bindings: z.record(
      z.string().max(512),
      z.object({
        paneKey: z.string().min(1).max(1024),
        token: z.string().regex(OSC7577_TOKEN_PATTERN),
        at: z.number()
      })
    ),
    trusted: z
      .array(z.union([trustSchema(), z.string().max(4096)]))
      .max(MAX_ENTRIES)
      // A yes remembered by executable alone (the first release), or without the file's content
      // (before BAD-2106), asks again.
      .transform((entries) =>
        entries.flatMap((entry) =>
          typeof entry !== 'string' && entry.content !== undefined
            ? [{ ...entry, content: entry.content }]
            : []
        )
      )
  })
}
export type ProgramResumeState = z.infer<ReturnType<typeof fileSchema>>

export function emptyProgramResumeState(): ProgramResumeState {
  return { version: 1, records: {}, bindings: {}, trusted: [] }
}

/** A missing or damaged file starts empty: nothing is offered from it. */
export async function readProgramResumeState(path: string): Promise<ProgramResumeState> {
  try {
    const parsed = fileSchema().safeParse(JSON.parse(await readFile(path, 'utf8')))
    return parsed.success ? parsed.data : emptyProgramResumeState()
  } catch {
    return emptyProgramResumeState()
  }
}

function newest<T extends { at: number }>(entries: Record<string, T>): Record<string, T> {
  const list = Object.entries(entries)
  if (list.length <= MAX_ENTRIES) {
    return entries
  }
  return Object.fromEntries(list.sort((a, b) => a[1].at - b[1].at).slice(-MAX_ENTRIES))
}

export async function writeProgramResumeState(
  path: string,
  state: ProgramResumeState
): Promise<void> {
  const bounded: ProgramResumeState = {
    version: 1,
    records: Object.fromEntries(Object.entries(state.records).slice(-MAX_ENTRIES)),
    bindings: newest(state.bindings),
    trusted: state.trusted.slice(-MAX_ENTRIES)
  }
  if (
    Object.keys(bounded.records).length === 0 &&
    Object.keys(bounded.bindings).length === 0 &&
    bounded.trusted.length === 0
  ) {
    await rm(path, { force: true })
    return
  }
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(bounded), { mode: 0o600 })
  // Best effort on file systems without modes.
  await chmod(temp, 0o600).catch(() => undefined)
  await rename(temp, path)
}
