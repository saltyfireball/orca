// Worker archive (FORK.md, BAD-669): one workspace's verdict becomes its cleanup row and sidebar
// status, and a workspace that is due is removed through the pass's injected `remove`.
import {
  isForcibleWorkerArchiveReason,
  type ForkWorkerArchiveReason,
  type ForkWorkerCleanupRow,
  type WorkerArchiveVerdict
} from '../../../shared/fork/worker-archive'
import type {
  WorkerArchiveDeps,
  WorkerArchiveOptions,
  WorkerArchiveOutcome,
  WorkerArchiveWorktree
} from './worker-archive-cleanup'

/** Turns one workspace's verdict into its row and status, removing it when it is due. */
export async function settleWorkspace(
  deps: WorkerArchiveDeps,
  options: WorkerArchiveOptions,
  outcome: WorkerArchiveOutcome,
  worktree: WorkerArchiveWorktree,
  owner: {
    botName: string | null
    finishedAtMs: number
    parentHome?: true
    workerAgents?: string[]
  },
  decide: () => Promise<WorkerArchiveVerdict>
): Promise<void> {
  const { rows, status } = outcome
  const base = {
    worktreeId: worktree.id,
    name: worktree.name,
    branch: worktree.branch,
    path: worktree.path,
    botName: owner.botName,
    finishedAtMs: owner.finishedAtMs,
    ...(owner.parentHome ? { parentHome: true as const } : {}),
    ...(owner.workerAgents?.length ? { workerAgents: owner.workerAgents } : {})
  }
  const skip = (
    reason: ForkWorkerArchiveReason,
    extra: Partial<ForkWorkerCleanupRow> = {},
    dueAtMs?: number
  ): void => {
    const canForce = isForcibleWorkerArchiveReason(reason)
    rows.push({ ...base, outcome: 'skip', reason, canForce, ...extra })
    status.push({
      worktreeId: worktree.id,
      reason,
      canForce,
      ...(dueAtMs !== undefined ? { dueAtMs } : {}),
      ...(extra.dirtyFiles !== undefined ? { dirtyFiles: extra.dirtyFiles } : {}),
      ...(extra.unlandedCommits !== undefined ? { unlandedCommits: extra.unlandedCommits } : {})
    })
  }
  if (worktree.unsupported) {
    skip(worktree.unsupported)
    return
  }
  const verdict = await decide()
  const confirmed = options.force?.has(worktree.id) === true
  if (
    verdict.kind === 'archive' ||
    (confirmed && verdict.kind !== 'wait' && !isUnforcible(verdict))
  ) {
    const landing = verdict.kind === 'archive' ? verdict.landing : undefined
    const nested = landing?.nestedWorktrees ?? []
    // Leftovers make the tree dirty to git: the removal forces, and Orca snapshots them first.
    const force = verdict.kind !== 'archive' || Boolean(landing?.leftoverFiles)
    const removed: ForkWorkerCleanupRow = {
      ...base,
      outcome: 'remove',
      canForce: false,
      ...(landing?.leftoverFiles ? { leftoverFiles: landing.leftoverFiles } : {}),
      ...(nested.length > 0 ? { nestedWorktrees: nested.length } : {}),
      ...(landing?.landedBy ? { landedBy: landing.landedBy } : {})
    }
    if (options.dryRun) {
      rows.push(removed)
      return
    }
    try {
      await (nested.length > 0
        ? deps.remove(worktree, force, nested)
        : deps.remove(worktree, force))
      rows.push(removed)
    } catch (error) {
      rows.push({
        ...base,
        outcome: 'failed',
        canForce: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    return
  }
  if (verdict.kind === 'wait') {
    skip('not-due', {}, verdict.dueAtMs)
  } else if (verdict.kind === 'hold') {
    skip(verdict.reason)
  } else {
    skip(verdict.reason, {
      dirtyFiles: verdict.landing.dirtyFiles,
      unlandedCommits: verdict.landing.unlandedCommits
    })
  }
}

/** A running worker, or an agent open in a workspace with none, is never removed anyway. */
function isUnforcible(verdict: { kind: string; reason?: string }): boolean {
  return (
    verdict.kind === 'hold' && (verdict.reason === 'running' || verdict.reason === 'agent-open')
  )
}
