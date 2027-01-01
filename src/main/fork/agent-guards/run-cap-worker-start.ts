// Agent guards (FORK.md "Spend caps for every agent", BAD-2321): a Run at its spend cap starts no more
// workers, hands a running agent no new task and launches no agent (BAD-2370). A chat's cap is read between its turns, so a coordinator in one long turn went on starting
// them, each with a first paid turn. Keep electron out of this file.
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../../runtime/rpc/core'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { forkPairingAgentCaller } from '../pairing-person/pairing-person-gate'
import { agentRunStarterOf } from './agent-guards-run-index'
import { agentGuardRunToJoin } from './agent-guards-scopes'
import { forkAgentGuardEngine } from './agent-guards-service'
import { runCapRefusal } from './automation-caps'

const RUN_SPEND_CAP_CODE = 'run_spend_cap_reached'

/** Hook (every worker start, here or on a paired server, and `dispatch --inject`, before anything is written): throws when the
 *  Run the caller works in or leads spent its cap. A paired Orca's own Run is checked on that Orca. */
export function forkRefuseWorkerOverRunCap(
  caller: OrchestrationEntryCaller | undefined,
  from: string | undefined
): void {
  if (caller?.kind === 'peer') {
    return
  }
  const session = sessionCallerOf(caller)
  // After /clear a chat's mail address is not its session id; the Run may know it by either.
  refuseOverCap([session?.sessionId, agentRunStarterOf(session?.address ?? from)])
}

/** Hook in agent-launch.ts (BAD-2370): the same for `orca agent launch` run by an agent of the Run.
 *  A person's launch is never held, and a paired computer's Run is checked there. */
export async function forkRefuseLaunchOverRunCap(
  context: Pick<
    RpcContext,
    'caller' | 'clientKind' | 'orchestrationCompatibilityEvidence' | 'runtime'
  >
): Promise<void> {
  const evidence = context.orchestrationCompatibilityEvidence
  if (!forkAgentGuardEngine() || !evidence || context.caller?.kind === 'paired-device') {
    return
  }
  const { agentSessionId, terminalHandle } = evidence
  if (agentSessionId) {
    const resolved = await resolveAgentConversation(
      context.runtime.parts.host,
      agentSessionId
    ).catch(() => null)
    if (resolved?.kind === 'chat') {
      refuseOverCap([resolved.record.sessionId, resolved.orcaSessionId])
      return
    }
  }
  // A person may type in a terminal its agent has left, whose Run still has its cap.
  if (terminalHandle && (await forkPairingAgentCaller(context, { terminalHandle })) !== null) {
    refuseOverCap([agentRunStarterOf(terminalHandle)])
  }
}

function refuseOverCap(ids: readonly (string | undefined)[]): void {
  const refusal = runCapRefusalFor(ids)
  if (refusal) {
    throw new OrchestrationError(RUN_SPEND_CAP_CODE, `${refusal} No effects were applied.`, {
      effectsApplied: false
    })
  }
}

function runCapRefusalFor(ids: readonly (string | undefined)[]): string | null {
  const engine = forkAgentGuardEngine()
  if (!engine) {
    return null
  }
  try {
    for (const id of new Set(ids)) {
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
