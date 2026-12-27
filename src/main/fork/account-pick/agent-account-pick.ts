// Agent account picks (FORK.md, BAD-2143): upstream v1.4.324 saves who picked the selected account and
// calls every pick outside its automatic switch a person's. A pick through the orca CLI is an agent's,
// so it is saved unmarked, as every pick was before, and never reads as the person's own choice.
import type { HostAccountPickCause } from '../../../shared/agent-accounts/managed-account-types'
import { getActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'

/** Hook in both runtime-selection.ts files: undefined marks nobody. */
export function forkAccountPickCause(
  by: HostAccountPickCause | undefined
): HostAccountPickCause | undefined {
  return by === 'person' && isAgentRpcCaller(getActiveRpcCaller()) ? undefined : by
}
