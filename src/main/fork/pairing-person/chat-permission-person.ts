// BAD-1822 (FORK.md "Owner-only actions"): agentSession.setOption sets a chat's permission mode, and
// upstream took any mode the agent offers from any caller. An agent that may not answer an approval
// card (BAD-1393) could so switch its own chat, or another, to Full access and skip the cards. No
// orca command sets the mode (the window, a paired window and the phone do), so a wider mode from a
// caller the transport does not prove is a person waits for a person's yes in the app, and a host
// with no window refuses. A narrower or equal mode, and every other option (model, effort), go at once.
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { agentChatPermissionModes } from '../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { forkRequirePairingPerson } from './pairing-person-gate'
import { forkChatLabel } from './person-ask-names'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

// 'own' defers to the agent's own configuration, which can be unrestricted.
const OWN_MODE = 'own'

/** The provider's modes in its own order, narrowest first, then 'own'; -1 for any other mode. */
function breadth(provider: string, mode: string): number {
  const modes = [...(agentChatPermissionModes(provider)?.modes ?? []), OWN_MODE]
  return modes.indexOf(mode)
}

/** True when `next` lets the chat do more than `current`. An unset current mode runs as Ask; a mode
 *  the provider does not list counts as wider than everything. */
export function forkPermissionModeWidens(
  provider: string,
  current: string | undefined,
  next: string
): boolean {
  const to = breadth(provider, next)
  if (to < 0) {
    return true
  }
  return to > Math.max(current === undefined ? 0 : breadth(provider, current), 0)
}

function transportAgent(ctx: GateContext): string {
  if (isAgentRpcCaller(ctx.caller)) {
    return ctx.caller?.kind === 'paired-device'
      ? 'the orca CLI on a paired computer, calling the agentSession RPC directly'
      : 'the orca CLI on this host, calling the agentSession RPC directly'
  }
  return 'a caller the host cannot tell is a person, calling the agentSession RPC'
}

/** Hook in structured-agent-session-prompt-response.ts: returns at once for a person and for any
 *  pick that does not widen the permission mode; otherwise after a person's yes. Throws the refusal. */
export async function forkChatPermissionWidenPerson(
  ctx: GateContext,
  current: { provider: string; permissionMode?: string } | null | undefined,
  params: { envelope: { sessionId: string }; key: string; value: string }
): Promise<void> {
  if (params.key !== AGENT_CHAT_PERMISSION_MODE_OPTION_ID || isPersonCaller(ctx) || !current) {
    return
  }
  if (!forkPermissionModeWidens(current.provider, current.permissionMode, params.value)) {
    return
  }
  const sessionId = params.envelope.sessionId
  const from = current.permissionMode ?? 'its default'
  await forkRequirePairingPerson(
    ctx,
    'chat-permission',
    { transportAgent: transportAgent(ctx) },
    `Permission mode from ${from} to ${params.value}.`,
    { label: (await forkChatLabel(ctx.runtime, sessionId)) ?? 'a chat', id: sessionId }
  )
}
