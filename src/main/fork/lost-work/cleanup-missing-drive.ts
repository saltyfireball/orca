// BAD-2127: workspace cleanup's Git evidence with the drive question. A checkout whose drive is not
// connected looks deleted, which upstream reads as clean; here it is unread, and the drive is named.
// BAD-2144: a paused operation counts as uncommitted work, which a clean status does not show.
import type { LostWorkMissingDrive } from '../../../shared/fork/lost-work'
import type { PausedOperation } from '../../../shared/fork/paused-operation'
import * as upstream from '../../workspaces/cleanup/scan/workspace-cleanup-git-evidence'
import { resolveWorkspaceCleanupWorktreeGitRoute } from '../../workspaces/cleanup/scan/workspace-cleanup-git-route'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from '../../workspaces/cleanup/scan/workspace-cleanup-scan-primitives'
import { readPausedOperation } from '../paused-operation/read-paused-operation'
import { forkUnpluggedDrive } from './unplugged-drive'

export type WorkspaceCleanupGitEvidence = upstream.WorkspaceCleanupGitEvidence & {
  missingDrive?: LostWorkMissingDrive
  pausedOperation?: PausedOperation
}

export const createEmptyWorkspaceCleanupGitEvidence: () => WorkspaceCleanupGitEvidence =
  upstream.createEmptyWorkspaceCleanupGitEvidence

export async function readWorkspaceCleanupGitEvidence(
  ...args: Parameters<typeof upstream.readWorkspaceCleanupGitEvidence>
): Promise<WorkspaceCleanupGitEvidence> {
  const evidence = await upstream.readWorkspaceCleanupGitEvidence(...args)
  const [worktree, repo, route] = args
  if (resolveWorkspaceCleanupWorktreeGitRoute(route, worktree, repo).kind !== 'local') {
    return evidence
  }
  if (!evidence.missingCheckout && !evidence.blockers.includes('git-status-error')) {
    // Unread evidence keeps the workspace already.
    return evidence.clean === null
      ? evidence
      : withPausedOperation(evidence, worktree.path, args[8]?.wslDistro, args[5])
  }
  const missingDrive = await readMissingDrive(worktree.path, args[5])
  return missingDrive
    ? {
        ...createEmptyWorkspaceCleanupGitEvidence(),
        blockers: ['git-status-error'],
        missingDrive
      }
    : evidence
}

async function withPausedOperation(
  evidence: upstream.WorkspaceCleanupGitEvidence,
  path: string,
  wslDistro: string | undefined,
  signal: AbortSignal | undefined
): Promise<WorkspaceCleanupGitEvidence> {
  try {
    const pausedOperation = await withWorkspaceCleanupTimeout(
      (wait) => readPausedOperation(path, { wslDistro, signal: wait }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking for a paused Git operation.',
      signal
    )
    return pausedOperation
      ? {
          ...evidence,
          clean: false,
          blockers: [...new Set([...evidence.blockers, 'dirty-files' as const])],
          pausedOperation
        }
      : evidence
  } catch {
    throwIfWorkspaceCleanupScanAborted(signal)
    return { ...createEmptyWorkspaceCleanupGitEvidence(), blockers: ['git-status-error'] }
  }
}

async function readMissingDrive(
  path: string,
  signal: AbortSignal | undefined
): Promise<LostWorkMissingDrive | null> {
  try {
    return await withWorkspaceCleanupTimeout(
      () => forkUnpluggedDrive(path),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out checking for a missing drive.',
      signal
    )
  } catch {
    throwIfWorkspaceCleanupScanAborted(signal)
    // A path that does not answer is not known to be deleted either.
    return { path, state: 'unknown' }
  }
}
