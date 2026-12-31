// BAD-1780 (FORK.md "MCP App tool calls need the person"): agentSession.mcpAppCallTool runs a tool
// of a chat's MCP App with the person's MCP credentials. Only the person's own app view calls it
// (the window, a paired window, a phone), and a tool that is not read-only runs only after the
// person confirms it there. Upstream took the `confirmed` flag from any caller, so the orca CLI
// speaking the RPC by hand could run a write tool unasked. Here the orca CLI is refused outright,
// and the flag counts only from a caller the transport proves is a person; from anyone else the
// call stops at the confirmation, which that caller cannot give.
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { FORK_PAIRING_NEEDS_PERSON_CODE } from '../../../shared/fork/pairing-person'

export class McpAppCallRefusedError extends Error {
  readonly code = FORK_PAIRING_NEEDS_PERSON_CODE
}

type Caller = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities'
>

/** Hook in structured-agent-session-mcp-app.ts: refuses the orca CLI and returns the confirmation
 *  the host honours, which only a person's own client may give. */
export function forkMcpAppCallConfirmed<Confirmed>(
  ctx: Caller,
  confirmed: Confirmed | undefined
): Confirmed | undefined {
  if (isAgentRpcCaller(ctx.caller)) {
    throw new McpAppCallRefusedError(
      "Refused: an MCP App's tool runs with the user's MCP credentials and only from the user's own view of the app, and the orca CLI asked. Ask the user to use the app in Orca."
    )
  }
  return confirmed && isPersonCaller(ctx) ? confirmed : undefined
}
