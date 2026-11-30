// A repeating sweep re-read every blocked worktree's git state (status, rev-list, ...) each pass:
// about 28 `git status` runs a minute on a Mac with 178 worktrees (BAD-1190). A blocked answer
// (dirty, unlanded, unreadable) is reused until the worktree's git state moves or STATE_CACHE_MS
// passes; an answer that lets the sweep act is never kept. Each worktree is still read fresh at
// least once per STATE_CACHE_MS, so plain edits to tracked files (which move nothing below) show.
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'

export const STATE_CACHE_MS = 30 * 60_000

/** The mtimes of the worktree's HEAD, index and HEAD log: commits, staging and branch moves change them. */
export async function readWorktreeFingerprint(path: string): Promise<string | null> {
  try {
    let gitDir = join(path, '.git')
    const entry = await stat(gitDir)
    if (entry.isFile()) {
      const pointer = (await readFile(gitDir, 'utf8')).match(/^gitdir:\s*(.+)$/m)?.[1]?.trim()
      if (!pointer) {
        return null
      }
      gitDir = isAbsolute(pointer) ? pointer : resolve(dirname(gitDir), pointer)
    }
    const parts = await Promise.all(
      ['HEAD', 'index', join('logs', 'HEAD')].map(async (name) =>
        stat(join(gitDir, name)).then(
          (file) => `${file.mtimeMs}:${file.size}`,
          () => '-'
        )
      )
    )
    return parts.join('|')
  } catch {
    return null
  }
}

export class BlockedReadCache<T> {
  private readonly entries = new Map<string, { atMs: number; fingerprint: string; value: T }>()

  constructor(private readonly ttlMs = STATE_CACHE_MS) {}

  /**
   * `ask` reads for real; `blocked` says the answer keeps the worktree held, so it may be reused.
   * Without a fingerprint nothing is reused.
   */
  async read(
    key: string,
    nowMs: number,
    fingerprint: () => Promise<string | null>,
    ask: () => Promise<T>,
    blocked: (value: T) => boolean
  ): Promise<T> {
    const print = await fingerprint().catch(() => null)
    const cached = this.entries.get(key)
    if (
      print !== null &&
      cached &&
      cached.fingerprint === print &&
      nowMs - cached.atMs < this.ttlMs
    ) {
      return cached.value
    }
    const value = await ask()
    if (print !== null && blocked(value)) {
      this.entries.set(key, { atMs: nowMs, fingerprint: print, value })
    } else {
      this.entries.delete(key)
    }
    return value
  }

  forget(key: string): void {
    this.entries.delete(key)
  }
}
