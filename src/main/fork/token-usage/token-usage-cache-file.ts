// Token usage (FORK.md, BAD-1367): the scan worker's saved per-file cache, so a restart does not
// read every session log again. Counts, ids, times, models, session ids and working folders only.
// Runs in the scan worker; never imported by main.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** One API message, counted once per message id. */
export type TranscriptCall = {
  id: string
  at: number
  model: string
  session: string
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

export type TranscriptFileRecord = {
  path: string
  mtimeMs: number
  size: number
  /** Bytes read so far; a log only grows, so a later read starts here. */
  offset: number
  calls: Map<string, TranscriptCall>
  /** Claude session id to the last working folder its rows named. */
  cwds: Map<string, string>
}

const VERSION = 1

type SavedCall = [string, number, string, string, number, number, number, number]
type SavedFile = {
  path: string
  mtimeMs: number
  size: number
  offset: number
  cwds: [string, string][]
  calls: SavedCall[]
}

const isNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const isStr = (value: unknown): value is string => typeof value === 'string'

function readCall(value: unknown): TranscriptCall | null {
  if (!Array.isArray(value) || value.length !== 8) {
    return null
  }
  const [id, at, model, session, input, cacheRead, cacheWrite, output] = value as unknown[]
  if (!isStr(id) || !isNum(at) || !isStr(model) || !isStr(session)) {
    return null
  }
  if (![input, cacheRead, cacheWrite, output].every(isNum)) {
    return null
  }
  return {
    id,
    at,
    model,
    session,
    input: input as number,
    cacheRead: cacheRead as number,
    cacheWrite: cacheWrite as number,
    output: output as number
  }
}

function readFileRecord(value: unknown): TranscriptFileRecord | null {
  const raw = typeof value === 'object' && value !== null ? (value as Partial<SavedFile>) : null
  if (!raw || !isStr(raw.path) || !isNum(raw.mtimeMs) || !isNum(raw.size) || !isNum(raw.offset)) {
    return null
  }
  const calls = new Map<string, TranscriptCall>()
  for (const entry of Array.isArray(raw.calls) ? raw.calls : []) {
    const call = readCall(entry)
    if (call) {
      calls.set(call.id, call)
    }
  }
  const cwds = new Map<string, string>()
  for (const entry of Array.isArray(raw.cwds) ? raw.cwds : []) {
    if (Array.isArray(entry) && isStr(entry[0]) && isStr(entry[1])) {
      cwds.set(entry[0], entry[1])
    }
  }
  return { path: raw.path, mtimeMs: raw.mtimeMs, size: raw.size, offset: raw.offset, calls, cwds }
}

/** The saved records; a missing, old or unreadable file gives none (the logs are read again). */
export async function readTokenUsageCache(path: string): Promise<TranscriptFileRecord[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    const raw =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
    if (raw.version !== VERSION || !Array.isArray(raw.files)) {
      return []
    }
    return raw.files.flatMap((entry) => readFileRecord(entry) ?? [])
  } catch {
    return []
  }
}

function savedFile(record: TranscriptFileRecord): SavedFile {
  return {
    path: record.path,
    mtimeMs: record.mtimeMs,
    size: record.size,
    offset: record.offset,
    cwds: [...record.cwds.entries()],
    calls: [...record.calls.values()].map((call) => [
      call.id,
      call.at,
      call.model,
      call.session,
      call.input,
      call.cacheRead,
      call.cacheWrite,
      call.output
    ])
  }
}

/** Written whole to a temporary file and renamed over the old one (mode 0600). */
export async function writeTokenUsageCache(
  path: string,
  records: Iterable<TranscriptFileRecord>
): Promise<void> {
  const files = [...records].map(savedFile)
  const temporary = `${path}.${randomUUID()}.tmp`
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  try {
    await writeFile(temporary, JSON.stringify({ version: VERSION, files }), { mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}
