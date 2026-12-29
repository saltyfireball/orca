// BAD-1822 (FORK.md "Owner-only actions"): agentSession.setOption sets a chat's permission mode, and
// upstream took any mode the agent offers from any caller. An agent that may not answer an approval
// card (BAD-1393) could so switch its own chat, or another, to Full access and skip the cards. No
// orca command sets the mode (the window, a paired window and the phone do), so a wider mode from a
// caller the transport does not prove is a person waits for a person's yes in the app, and a host
// with no window refuses. A narrower or equal mode, and every other option (model, effort), go at once.
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { agentChatPermissionModes } from '../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { forkRequirePairingPerson } from './pairing-person-gate'
import { forkChatLabel } from './person-ask-names'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

// 'own' defers to the agent's own configuration, which can be unrestricted.
const OWN_MODE = 'own'
// BAD-1855: own may ask for every tool, so it is no limit above these; leaving it for one widens.
const ABOVE_OWN = new Set(['auto', 'full-access'])

/** The provider's modes in its own order, narrowest first, then 'own'; -1 for any other mode. */
function breadth(provider: string, mode: string): number {
  const modes = [...(agentChatPermissionModes(provider)?.modes ?? []), OWN_MODE]
  return modes.indexOf(mode)
}

/** True when `next` lets the chat do more than `current`. An unset current mode runs as Ask; a mode
 *  the provider does not list counts as wider than everything; from own, auto and full access widen. */
export function forkPermissionModeWidens(
  provider: string,
  current: string | undefined,
  next: string
): boolean {
  const to = breadth(provider, next)
  if (to < 0) {
    return true
  }
  if (current === OWN_MODE && next !== OWN_MODE) {
    return ABOVE_OWN.has(next)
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

/** v1.4.320: upstream refuses a permission mode change from any caller but a person's app. An agent's
 *  orca CLI, or a client the host cannot name, keeps the fork's rule instead: a wider mode asks a
 *  person. A plugin, and an agent session behind a window's or phone's identity, get upstream's. */
export function forkPermissionChangeAsksPerson(
  ctx: Pick<RpcContext, 'caller' | 'plugin'>
): boolean {
  return ctx.plugin === undefined && (ctx.caller === undefined || isAgentRpcCaller(ctx.caller))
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

/** BAD-1855: agentSession.create's own pick of a permission mode. A caller the transport does not
 *  prove is a person waits for a person's yes when the mode is wider than both the owner's default
 *  for that agent and the caller's own chat (when the host knows it); a host with no window refuses. */
export async function forkChatCreatePermissionPerson(
  ctx: GateContext & {
    runtime: {
      parts: {
        chatHost: {
          structuredAgentSessionLaunchSeedOptions(agent: string): Record<string, string> | undefined
        }
      }
    }
  },
  params: {
    agent: string
    envelope: { sessionId: string }
    options?: Record<string, string>
    forkOf?: () => Promise<string>
  },
  callerChatMode: string | undefined = callerChatPermissionMode(ctx)
): Promise<void> {
  const asked = params.options?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  if (asked === undefined || isPersonCaller(ctx)) {
    return
  }
  const ownerDefault = ctx.runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions(
    params.agent
  )?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
  if (!forkPermissionModeWidens(params.agent, ownerDefault, asked)) {
    return
  }
  if (
    callerChatMode !== undefined &&
    !forkPermissionModeWidens(params.agent, callerChatMode, asked)
  ) {
    return
  }
  await forkRequirePairingPerson(
    ctx,
    'chat-permission',
    { transportAgent: transportAgent(ctx) },
    `${params.forkOf ? `A fork of ${await params.forkOf()}` : `A new ${params.agent} chat`} at ${asked}; your default for ${params.agent} is ${ownerDefault ?? 'Ask'}${callerChatMode ? ` and the asking chat runs at ${callerChatMode}` : ''}.`,
    { label: 'a new chat', id: params.envelope.sessionId }
  )
}

/** BAD-1919: a create with forkFrom takes no options and inherits the source chat's permission mode
 *  (structured-agent-session-fork.ts), so that mode is the one the fork asks for. */
export async function forkChatForkPermissionPerson(
  ctx: Parameters<typeof forkChatCreatePermissionPerson>[0],
  params: { agent: string; envelope: { sessionId: string }; forkFrom: { sessionId: string } },
  callerChatMode: string | undefined = callerChatPermissionMode(ctx)
): Promise<void> {
  const source = params.forkFrom.sessionId
  const sourceMode = getStructuredAgentSessionHost()?.deps.store.getRecord(source)?.permissionMode
  if (!sourceMode || isPersonCaller(ctx)) {
    return
  }
  await forkChatCreatePermissionPerson(
    ctx,
    {
      agent: params.agent,
      envelope: params.envelope,
      options: { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: sourceMode },
      forkOf: async () => (await forkChatLabel(ctx.runtime, source)) ?? 'a chat'
    },
    callerChatMode
  )
}

/** The permission mode of the chat the orchestration entry resolved the caller to, if any. */
function callerChatPermissionMode(ctx: GateContext): string | undefined {
  const session = sessionCallerOf(ctx.orchestrationCaller)
  return session
    ? getStructuredAgentSessionHost()?.deps.store.getRecord(session.sessionId)?.permissionMode
    : undefined
}
