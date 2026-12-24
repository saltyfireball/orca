// Fork hooks for worker-worktree-creation.ts. That upstream file sits at max-lines, so the fork's
// create fields come as one spread and four of its imports come through this module's one namespace
// import (since v1.4.317).
export type {
  WorkerEffect,
  WorkerSetupReceipt
} from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
export { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
export { wasCreatedWorktreeSetupSkipped } from '../../workspace-hooks/created-worktree-setup-trust'
export { joinWorkerStartWarnings } from '../../runtime/rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'

/** The fork's fields on a worker's new workspace: BAD-694 `--card` links it to its Linear card, and
 *  BAD-1720 runs no repository hook or filter in the checkout unless the project is trusted. */
export function forkWorkerWorktreeFields(card: string | undefined): {
  linkedLinearIssue?: string
  forkRepoProgramsOff: true
} {
  return { ...(card ? { linkedLinearIssue: card.toUpperCase() } : {}), forkRepoProgramsOff: true }
}
