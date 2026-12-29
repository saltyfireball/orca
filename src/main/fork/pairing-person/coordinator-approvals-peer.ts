// BAD-1681 (FORK.md "A paired coordinator's approvals flag needs this host's setting"): whether an
// agent may allow a worker's permission prompt is the setting of the host that runs the worker.
// Upstream v1.4.302 (#61204) also let a paired peer's call that says its own setting is on allow it
// with this host's setting off. That flag is the caller's own report, so here it only narrows: this
// host's setting must be on, and a paired coordinator's call must carry the flag as well (its own
// owner switched it on too; an Orca from before the flag sends none and leaves the prompt for a
// person).
import type { ForkRuntimeParts } from '../runtime-parts'
import type { RpcContext } from '../../runtime/rpc/core'

export function forkCoordinatorApprovalsAllowed(
  ctx: Pick<RpcContext, 'orchestrationCaller'> & {
    runtime: ForkRuntimeParts<{ orchestration: 'coordinatorApprovalsEnabled' }>
  }
): boolean {
  if (!ctx.runtime.parts.orchestration.coordinatorApprovalsEnabled()) {
    return false
  }
  return (
    ctx.orchestrationCaller?.kind !== 'peer' ||
    ctx.orchestrationCaller.coordinatorApprovalsEnabled === true
  )
}
