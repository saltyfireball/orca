// BAD-1864 (FORK.md "MCP server forms are answered by a person"): since upstream v1.4.311 an MCP
// server's form in a Claude chat becomes a question card, as Codex and ACP forms already did, and
// agentSession.respondToQuestion took any caller while respondToApproval refuses the orca CLI
// (BAD-1393). A server that asks to confirm a deploy as a yes or no field could so be answered by
// an agent speaking the RPC. A form's card is marked personOnly where the provider builds it, and
// the orca CLI's answer to a marked card is refused; an agent's own question stays open to agents.
import type { AcpRequestPresentation } from '../../acp/acp-dialects/acp-dialect'
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { AgentApprovalAnswerRefusedError } from '../pairing-person/agent-approval-answer'

/** The presentation of an MCP server's form, its question card marked for a person only. */
export function forkMcpFormPresentation<P extends Pick<AcpRequestPresentation, 'body'>>(
  presentation: P
): P {
  return presentation.body.kind === 'question'
    ? { ...presentation, body: { ...presentation.body, personOnly: true } }
    : presentation
}

/** Hook in respondToQuestion: refuses the orca CLI's answer to a card an MCP server's form raised. */
export async function forkRefuseAgentFormAnswer(
  ctx: Pick<RpcContext, 'caller'>,
  readItem: () => Promise<{ body: { kind: string; personOnly?: unknown } } | null | undefined>
): Promise<void> {
  if (!isAgentRpcCaller(ctx.caller)) {
    return
  }
  const item = await readItem().catch(() => null)
  if (item?.body.kind === 'question' && item.body.personOnly === true) {
    throw new AgentApprovalAnswerRefusedError(
      "Refused: answering an MCP server's form needs a person, and the orca CLI asked. Ask the user to answer it in Orca or on their phone."
    )
  }
}
