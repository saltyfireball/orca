// The owner's deputy (BAD-1505): the log the owner reads of everything done under the grant, on this
// host and relayed to paired servers. `fork-deputy-log.jsonl` in the app's data folder, mode 0600, one
// entry per line, kept to the newest MAX_ENTRIES. Writes are serialized; a failed write is logged and
// never fails the act it records.
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ForkDeputyLogEntry } from '../../../shared/fork/deputy'

export const DEPUTY_LOG_FILE_NAME = 'fork-deputy-log.jsonl'
const MAX_ENTRIES = 2_000
/** Lines past the bound before the file is rewritten. */
const SLACK = 200
const DEFAULT_LIMIT = 50

function logPath(): string | null {
  return hasAppEnvironment()
    ? join(getAppEnvironment().getPath('userData'), DEPUTY_LOG_FILE_NAME)
    : null
}

let tail: Promise<unknown> = Promise.resolve()

async function readLines(path: string): Promise<string[]> {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter((line) => line.trim().length > 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw error
  }
}

function parse(line: string): ForkDeputyLogEntry | null {
  try {
    const value: unknown = JSON.parse(line)
    return value && typeof value === 'object' && 'action' in value && 'botId' in value
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this module writes the file, one entry per line.
        (value as ForkDeputyLogEntry)
      : null
  } catch {
    return null
  }
}

async function append(path: string, entry: ForkDeputyLogEntry): Promise<void> {
  await appendFile(path, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 })
  const lines = await readLines(path)
  if (lines.length > MAX_ENTRIES + SLACK) {
    const next = `${path}.next`
    await writeFile(next, `${lines.slice(-MAX_ENTRIES).join('\n')}\n`, { mode: 0o600 })
    await rename(next, path)
  }
}

/** Records one act; resolves once written (or once the write failed and was logged). */
export function recordForkDeputyAct(entry: ForkDeputyLogEntry): Promise<void> {
  const path = logPath()
  if (!path) {
    return Promise.resolve()
  }
  const write = tail.then(() =>
    append(path, entry).catch((error: unknown) => {
      console.warn('[deputy] could not write the log:', error)
    })
  )
  tail = write
  return write
}

/** The newest entries, newest first. */
export async function readForkDeputyLog(limit = DEFAULT_LIMIT): Promise<ForkDeputyLogEntry[]> {
  const path = logPath()
  if (!path) {
    return []
  }
  await tail
  const entries = (await readLines(path)).map(parse).filter((entry) => entry !== null)
  return entries.slice(-limit).toReversed()
}
