// Fork hooks for legacy-remote/federation.ts, the legacy attach on a paired server. That upstream
// file sits at max-lines, so two of its own imports come through here with the fork's hooks, one
// namespace import, and each hook is one call (BAD-1640).
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { forkStoreDoneContract } from './completion-contract/completion-gate-live'
import { forkRefuseTerminalWorkerWhilePaused } from './pause-all/pause-all-terminal-worker-start'
import { forkPinAttachedReviewer } from './reviewer-gate/reviewer-gate-live'

export { failFederatedAttachmentWithReceipt } from '../runtime/orchestration/legacy-remote/federation-start-receipt'
export { reusedWorkerLaunchReceipt } from '../runtime/rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'

/** BAD-818: a start that would launch a terminal agent is refused while paused, before any effect;
 *  `--terminal` reusing a running agent is a message, not a launch. Returns `createsWorktree`. */
export function forkPausedAttach(
  createsWorktree: boolean,
  params: { terminal?: string }
): boolean {
  if (createsWorktree || !params.terminal) {
    forkRefuseTerminalWorkerWhilePaused(false)
  }
  return createsWorktree
}

/** BAD-763: the Task's done checks and review come with it, so this host gates the done. */
export function forkKeepAttachedContract(
  db: OrchestrationDb,
  params: { taskId: string },
  agent: string | null | undefined
): void {
  forkStoreDoneContract(db, params.taskId, params)
  forkPinAttachedReviewer(db, params.taskId, agent)
}
