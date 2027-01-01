// Token usage (FORK.md, BAD-1367): where Claude Code keeps a session's logs: its own, and one for
// each sub-agent in the session's folder. Shared by the token usage view's scan worker and, in
// main, the spend of a terminal Claude (BAD-2371).
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** projects/<folder>/<session>.jsonl and projects/<folder>/<session>/subagents/<agent>.jsonl */
const MAX_DEPTH = 4
const SESSION_FOLDER_DEPTH = 3
const STAT_BATCH = 64

type SessionLog = { path: string; mtimeMs: number; size: number }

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
export function listSessionLogs(
  roots: readonly string[],
  notBefore: number
): Promise<SessionLog[]> {
  return listLogs(roots, 1, notBefore)
}

/** The logs of one session's sub-agents changed since `notBefore` (BAD-2371). */
export function listSubagentLogs(sessionLog: string, notBefore: number): Promise<SessionLog[]> {
  return listLogs([sessionLog.slice(0, -'.jsonl'.length)], SESSION_FOLDER_DEPTH, notBefore)
}

async function listLogs(
  roots: readonly string[],
  depth: number,
  notBefore: number
): Promise<SessionLog[]> {
  const paths: string[] = []
  for (const root of new Set(roots)) {
    await walk(root, depth, paths)
  }
  const unique = [...new Set(paths)]
  const found: SessionLog[] = []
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
