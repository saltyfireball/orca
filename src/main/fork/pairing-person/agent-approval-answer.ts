// BAD-1393 (FORK.md "Owner-only actions"): a chat's approval card is answered by a person: the Orca
// window, a phone or a paired window. The orca CLI, on this host or over a device's pairing, is what
// agents run, and no orca command answers a card, so a call from it is an agent speaking the RPC.
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { FORK_PAIRING_NEEDS_PERSON_CODE } from '../../../shared/fork/pairing-person'

export class AgentApprovalAnswerRefusedError extends Error {
  readonly code = FORK_PAIRING_NEEDS_PERSON_CODE
}

export function forkRefuseAgentApprovalAnswer(ctx: Pick<RpcContext, 'caller'>): void {
  if (isAgentRpcCaller(ctx.caller)) {
    throw new AgentApprovalAnswerRefusedError(
      "Refused: answering a chat's approval card needs a person, and the orca CLI asked. Ask the user to answer it in Orca or on their phone."
    )
  }
}
