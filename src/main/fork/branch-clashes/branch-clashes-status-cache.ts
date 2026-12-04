// Branch clashes (BAD-1418): each check ran `git status` in every branch worktree, idle or not
// (about 1,800 an hour on a host with ~200 old workspaces, one each per 5.4 minutes). A worktree's
// uncommitted files are now kept until something says they may have moved: its HEAD, index or HEAD
// log (commits, staging, checkouts), its workspace's activity stamps (a terminal started or ended,
// typed into, an agent's turn began or ended) or an agent working there now, output from one of its
// terminals since the last read, or IDLE_STATUS_MS passing (an edit made outside Orca and left
// unstaged). With no activity reader nothing is kept, so every check reads as before.
import { readWorktreeFingerprint } from '../worktree-read-cache'

/** The longest a kept answer lives with nothing moving: edits made outside Orca show by then. */
export const IDLE_STATUS_MS = 6 * 60 * 60_000
const CACHE_LIMIT = 2000

export type ClashWorktreeActivity = {
  /** The workspace's activity stamps; any change reads again. */
  stamp: string
  /** An agent is working in the workspace now: read every check. */
  busy: boolean
  /** The newest output any of its terminals printed (epoch ms), or null. */
  outputAt: number | null
}

/** What a workspace shows of its activity, by worktree id. */
export type ClashActivityReader = (worktreeId: string) => ClashWorktreeActivity

type Entry = { atMs: number; fingerprint: string; stamp: string; files: string[] }

export class ClashStatusCache {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly idleMs = IDLE_STATUS_MS) {}

  /** `ask` runs `git status`; null (a failed read) is never kept. */
  async read(
    worktree: { id: string; path: string },
    nowMs: number,
    activity: ClashActivityReader | undefined,
    ask: () => Promise<string[] | null>
  ): Promise<string[] | null> {
    if (!activity) {
      return ask()
    }
    const now = activity(worktree.id)
    const stampOf = () => readWorktreeFingerprint(worktree.path).catch(() => null)
    const cached = this.entries.get(worktree.path)
    if (
      cached &&
      !now.busy &&
      cached.fingerprint === (await stampOf()) &&
      cached.stamp === now.stamp &&
      (now.outputAt ?? 0) < cached.atMs &&
      nowMs - cached.atMs < this.idleMs
    ) {
      return cached.files
    }
    const files = await ask()
    // Stamped after the read: `status` may refresh the index itself, which must not read as a change.
    const fingerprint = await stampOf()
    this.entries.delete(worktree.path)
    if (files !== null && fingerprint !== null) {
      this.entries.set(worktree.path, { atMs: nowMs, fingerprint, stamp: now.stamp, files })
      while (this.entries.size > CACHE_LIMIT) {
        const oldest = this.entries.keys().next().value
        if (oldest === undefined) {
          break
        }
        this.entries.delete(oldest)
      }
    }
    return files
  }

  get size(): number {
    return this.entries.size
  }
}
