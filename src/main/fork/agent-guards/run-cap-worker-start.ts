// Agent guards (FORK.md "Spend caps for every agent", BAD-2321): a Run at its spend cap starts no more
// workers. A chat's cap is read between its turns, so a coordinator in one long turn went on starting
// them, each with a first paid turn. Keep electron out of this file.
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { agentRunStarterOf } from './agent-guards-run-index'
import { agentGuardRunToJoin } from './agent-guards-scopes'
import { forkAgentGuardEngine } from './agent-guards-service'
import { runCapRefusal } from './automation-caps'

const RUN_SPEND_CAP_CODE = 'run_spend_cap_reached'

/** Hook (every worker start, here or on a paired server, before anything is written): throws when the
 *  Run the caller works in or leads spent its cap. A paired Orca's own Run is checked on that Orca. */
export function forkRefuseWorkerOverRunCap(
  caller: OrchestrationEntryCaller | undefined,
  from: string | undefined
): void {
  if (caller?.kind === 'peer') {
    return
  }
  const refusal = runCapRefusalFor(caller, from)
  if (refusal) {
    throw new OrchestrationError(RUN_SPEND_CAP_CODE, `${refusal} No effects were applied.`, {
      effectsApplied: false
    })
  }
}

function runCapRefusalFor(
  caller: OrchestrationEntryCaller | undefined,
  from: string | undefined
): string | null {
  const engine = forkAgentGuardEngine()
  if (!engine) {
    return null
  }
  try {
    const session = sessionCallerOf(caller)
    // After /clear a chat's mail address is not its session id; the Run may know it by either.
    const ids = new Set([session?.sessionId, agentRunStarterOf(session?.address ?? from)])
    for (const id of ids) {
      const cap = id ? engine.caps.reachedRunCap(agentGuardRunToJoin(id)) : null
      if (cap) {
        return runCapRefusal(cap)
      }
    }
  } catch (error) {
    // A broken cap check never stops a worker, as it never stops an automation.
    console.warn('[fork-agent-guards] could not check a Run cap', error)
  }
  return null
}
