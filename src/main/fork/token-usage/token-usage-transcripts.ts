// Token usage (FORK.md, BAD-1367): Claude Code's session logs on this machine, summed per Claude
// session and model for a time window. Every assistant row carries its API message's usage and
// model; one message spans several rows (one per content block), and a resumed or forked session
// copies earlier rows into another file, so each message id counts once on this machine. Only the
// usage, model, time, session id and working folder of a row are kept: no text is read out. Each
// file is read once and then only its new bytes. Runs in the scan worker; never imported by main.
import { readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { claudeUsageObservation } from '../usage-ledger/claude-usage-frames'
import { readTranscriptRows } from '../usage-ledger/transcript-usage'
import {
  readTokenUsageCache,
  writeTokenUsageCache,
  type TranscriptCall,
  type TranscriptFileRecord
} from './token-usage-cache-file'
import {
  addForkTokens,
  FORK_NO_TOKENS,
  FORK_TOKEN_USAGE_MAX_DAYS,
  type ForkTokenModels
} from '../../../shared/fork/token-usage'

const DAY_MS = 24 * 60 * 60 * 1000
/** Records are kept a day past the widest window anyone can ask for. */
const KEEP_MS = (FORK_TOKEN_USAGE_MAX_DAYS + 1) * DAY_MS
/** projects/<folder>/<session>.jsonl and projects/<folder>/<session>/subagents/<agent>.jsonl */
const MAX_DEPTH = 4
const STAT_BATCH = 64
const UNKNOWN_MODEL = 'unknown'

type Found = { path: string; mtimeMs: number; size: number }

async function walk(dir: string, depth: number, into: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && depth < MAX_DEPTH) {
      await walk(path, depth + 1, into)
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      into.push(path)
    }
  }
}

/** Every session log under the roots changed since `notBefore`. */
export async function listSessionLogs(
  roots: readonly string[],
  notBefore: number
): Promise<Found[]> {
  const paths: string[] = []
  for (const root of new Set(roots)) {
    await walk(root, 1, paths)
  }
  const unique = [...new Set(paths)]
  const found: Found[] = []
  for (let index = 0; index < unique.length; index += STAT_BATCH) {
    const batch = unique.slice(index, index + STAT_BATCH)
    const stats = await Promise.all(batch.map((path) => stat(path).catch(() => null)))
    stats.forEach((info, offset) => {
      if (info?.isFile() && info.mtimeMs >= notBefore) {
        found.push({ path: batch[offset], mtimeMs: info.mtimeMs, size: info.size })
      }
    })
  }
  return found
}

function feedLine(record: TranscriptFileRecord, line: string): void {
  // Cheap test first: most rows are user turns, tool results and progress.
  if (!line.includes('"assistant"') || !line.includes('"usage"')) {
    return
  }
  let row: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return
    }
    row = parsed as Record<string, unknown>
  } catch {
    return
  }
  const observation = row.type === 'assistant' ? claudeUsageObservation(row) : null
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
  if (observation?.kind !== 'call' || !Number.isFinite(at)) {
    return
  }
  const session =
    typeof row.sessionId === 'string' && row.sessionId
      ? row.sessionId
      : basename(record.path, '.jsonl')
  if (typeof row.cwd === 'string' && row.cwd) {
    record.cwds.set(session, row.cwd)
  }
  const { usage } = observation
  const seen = record.calls.get(observation.callId)
  record.calls.set(observation.callId, {
    id: observation.callId,
    at: seen?.at ?? at,
    model: seen?.model ?? observation.model ?? UNKNOWN_MODEL,
    session: seen?.session ?? session,
    // A message's rows repeat its usage; the highest of each count is the message's.
    input: Math.max(seen?.input ?? 0, usage.inputTokens),
    cacheRead: Math.max(seen?.cacheRead ?? 0, usage.cacheReadTokens),
    cacheWrite: Math.max(seen?.cacheWrite ?? 0, usage.cacheWriteTokens),
    output: Math.max(seen?.output ?? 0, usage.outputTokens)
  })
}

async function readNewRows(record: TranscriptFileRecord): Promise<void> {
  for (;;) {
    const chunk = await readTranscriptRows(record.path, record.offset)
    if (chunk.offset === record.offset) {
      return
    }
    record.offset = chunk.offset
    for (const line of chunk.lines) {
      feedLine(record, line)
    }
  }
}

export type SessionSum = { models: ForkTokenModels }

export class TokenTranscriptCache {
  private readonly files = new Map<string, TranscriptFileRecord>()
  private loaded = false
  private dirty = false

  constructor(private readonly cacheFile: string | null) {}

  /** Reads what changed under the roots since `notBefore`; returns how many logs are in range. */
  async refresh(roots: readonly string[], notBefore: number, now: number): Promise<number> {
    if (!this.loaded) {
      this.loaded = true
      for (const record of this.cacheFile ? await readTokenUsageCache(this.cacheFile) : []) {
        this.files.set(record.path, record)
      }
    }
    const found = await listSessionLogs(roots, notBefore)
    for (const file of found) {
      const known = this.files.get(file.path)
      if (known && known.size === file.size && known.mtimeMs === file.mtimeMs) {
        continue
      }
      // A log only grows; a smaller one was replaced, so it is read from the start.
      const record: TranscriptFileRecord =
        known && file.size >= known.offset
          ? known
          : { path: file.path, mtimeMs: 0, size: 0, offset: 0, calls: new Map(), cwds: new Map() }
      await readNewRows(record)
      record.mtimeMs = file.mtimeMs
      record.size = file.size
      this.files.set(file.path, record)
      this.dirty = true
    }
    this.prune(now)
    return found.length
  }

  private prune(now: number): void {
    for (const [path, record] of this.files) {
      if (record.mtimeMs < now - KEEP_MS) {
        this.files.delete(path)
        this.dirty = true
      }
    }
  }

  /** Saves the records when a read changed them; a failed save only costs the next start. */
  async persist(): Promise<void> {
    if (!this.dirty || !this.cacheFile) {
      return
    }
    this.dirty = false
    await writeTokenUsageCache(this.cacheFile, this.files.values()).catch((error: unknown) => {
      console.warn('[fork-token-usage] Could not save the scan cache:', error)
    })
  }

  /** Claude session id to the working folder it last named (the newest file's wins). */
  cwds(): Map<string, string> {
    const cwds = new Map<string, string>()
    const ordered = [...this.files.values()].sort((left, right) => left.mtimeMs - right.mtimeMs)
    for (const record of ordered) {
      for (const [session, cwd] of record.cwds) {
        cwds.set(session, cwd)
      }
    }
    return cwds
  }

  /**
   * Per window, Claude session id to tokens per model. A message id in several files counts in
   * the oldest one (the original of a copied history), so every message is counted once.
   */
  sums(windows: readonly { sinceMs: number }[], now: number): Map<string, SessionSum>[] {
    const result = windows.map(() => new Map<string, SessionSum>())
    const ordered = [...this.files.values()].sort(
      (left, right) => left.mtimeMs - right.mtimeMs || left.path.localeCompare(right.path)
    )
    const claimed = new Set<string>()
    for (const record of ordered) {
      for (const call of record.calls.values()) {
        if (claimed.has(call.id)) {
          continue
        }
        claimed.add(call.id)
        windows.forEach((window, index) => {
          if (call.at >= window.sinceMs && call.at <= now) {
            addCall(result[index], call)
          }
        })
      }
    }
    return result
  }
}

function addCall(sums: Map<string, SessionSum>, call: TranscriptCall): void {
  const sum = sums.get(call.session) ?? { models: {} }
  sums.set(call.session, sum)
  sum.models[call.model] ??= { ...FORK_NO_TOKENS }
  addForkTokens(sum.models[call.model], {
    messages: 1,
    input: call.input,
    cacheRead: call.cacheRead,
    cacheWrite: call.cacheWrite,
    output: call.output
  })
}
