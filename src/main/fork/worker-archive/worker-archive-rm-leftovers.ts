// Worker archive (FORK.md, BAD-1165): a plain `orca worktree rm` of a finished worker workspace
// whose uncommitted files are all already on a base. Git refuses to remove a dirty tree, so such a
// removal forces, as the worker cleanup does, after the BAD-677 snapshot of those files. Only when
// this host's own worker cleanup, asked as a dry run for that one workspace, would remove it; any
// doubt leaves the removal unforced, so git keeps refusing a dirty tree.
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { runForkWorkerCleanupLocal } from './worker-archive-service'

const STATUS_TIMEOUT_MS = 15_000

/** True when an unforced removal of `selector` should force past leftovers. */
async function forkRemovalForcesLeftovers(runtime: unknown, selector: string): Promise<boolean> {
  try {
    if (
      typeof runtime !== 'object' ||
      runtime === null ||
      !('showManagedWorktree' in runtime) ||
      typeof runtime.showManagedWorktree !== 'function'
    ) {
      return false
    }
    const target: unknown = await runtime.showManagedWorktree(selector)
    if (
      typeof target !== 'object' ||
      target === null ||
      !('id' in target) ||
      !('path' in target) ||
      typeof target.id !== 'string' ||
      typeof target.path !== 'string'
    ) {
      return false
    }
    const status = await gitExecFileAsync(['status', '--porcelain', '--untracked-files=all'], {
      cwd: target.path,
      signal: AbortSignal.timeout(STATUS_TIMEOUT_MS)
    })
    if (status.stdout.trim().length === 0) {
      return false
    }
    const plan = await runForkWorkerCleanupLocal(runtime, { dryRun: true, only: [target.id] })
    const row = plan.rows.find((entry) => entry.worktreeId === target.id)
    return row?.outcome === 'remove' && Boolean(row.leftoverFiles) && !row.nestedWorktrees
  } catch {
    return false
  }
}

/** Hook (worktree.rm): `params` with `force` when an unforced removal should force past leftovers. */
export async function withForkLeftoverForce<
  T extends { worktree: string; force?: boolean; approvedNestedWorktrees?: unknown }
>(runtime: unknown, params: T): Promise<T> {
  return !params.force &&
    !params.approvedNestedWorktrees &&
    (await forkRemovalForcesLeftovers(runtime, params.worktree))
    ? { ...params, force: true }
    : params
}
