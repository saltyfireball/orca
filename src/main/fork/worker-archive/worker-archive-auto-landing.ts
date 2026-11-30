// BAD-1190: the timer pass re-read every blocked workspace (status, ls-tree, cherry, ...) each
// minute. A blocked landing (dirty, unlanded or unreadable) is reused until the workspace's git
// state moves or the cache's age passes; one that lets the archive act is never kept.
import type { WorkerWorkspaceLanding } from '../../../shared/fork/worker-archive'
import { BlockedReadCache, readWorktreeFingerprint } from '../worktree-read-cache'
import type { WorkerArchiveWorktree } from './worker-archive-cleanup'

const autoLandings = new BlockedReadCache<WorkerWorkspaceLanding>()

export function readAutoWorkerArchiveLanding(
  worktree: Pick<WorkerArchiveWorktree, 'id' | 'path' | 'lastActivityAt'>,
  read: () => Promise<WorkerWorkspaceLanding>
): Promise<WorkerWorkspaceLanding> {
  return autoLandings.read(
    // A workspace used again is read again, whatever its git state.
    `${worktree.id}\n${worktree.lastActivityAt}`,
    Date.now(),
    () => readWorktreeFingerprint(worktree.path),
    read,
    (landing) => landing.dirtyFiles !== 0 || landing.unlandedCommits !== 0
  )
}
