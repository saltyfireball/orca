// Fork hooks for federated-worker-start.ts (FORK.md "Completion contract", BAD-763). That upstream
// file sits at max-lines, so its child-parent import comes through here with the fork's, and the
// carry's two steps fold into existing lines (BAD-1640):
// - `forkCarryCheckedServerName` runs where the launch plan's server name is read, so a server that
//   cannot take the Task's contract is still refused before anything is created;
// - `forkAttachFields` adds the carry's request fields beside upstream's child-parent fields.
import type { FederatedWorkerStartRequest } from '../runtime/orchestration/legacy-remote-home/federated-worker-start-request'
import { federatedAttachParent } from '../runtime/orchestration/legacy-remote-home/federated-worker-child-parent'
import { forkFederatedStartCarry } from './completion-contract/contract-carry-start'

export { resolveFederatedChildParent } from '../runtime/orchestration/legacy-remote-home/federated-worker-child-parent'

type Carry = ReturnType<typeof forkFederatedStartCarry>

const carries = new WeakMap<FederatedWorkerStartRequest, Carry>()

/** Refuses a server that cannot carry the Task's contract; returns the server name unchanged. */
export function forkCarryCheckedServerName(
  start: FederatedWorkerStartRequest,
  serverName: string,
  capabilities: readonly string[] | undefined
): string {
  carries.set(start, forkFederatedStartCarry(start, serverName, capabilities))
  return serverName
}

/** Upstream's child-parent fields, then the carry's fields for this Task. */
export function forkAttachFields(
  start: FederatedWorkerStartRequest,
  childParent: Parameters<typeof federatedAttachParent>[0],
  taskId: string
): ReturnType<typeof federatedAttachParent> & Partial<NonNullable<ReturnType<Carry>>> {
  return { ...federatedAttachParent(childParent), ...carries.get(start)?.(taskId) }
}
