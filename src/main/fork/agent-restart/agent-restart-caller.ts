// BAD-1541 (FORK.md "Restart a chat's agent"): who may restart which chat's agent. An agent (BAD-1390's
// test: an orchestration caller, an agent marker in the CLI's environment, or a terminal that hosts an
// agent) restarts its own chat's agent; another chat's waits for a person's yes in the app (refused
// on a host with no window). While Pause all is on an agent's restart stops and starts nothing. The
// chat menu, a phone and a person's own terminal restart as before. The fields are the caller's own
// report, as for BAD-1390; since BAD-2107 the chat it names is checked against where its process runs.
import {
  FORK_AGENT_RESTART_METHOD,
  type ForkAgentRestartParams,
  type ForkAgentRestartResult
} from '../../../shared/fork/agent-restart'
import type { RpcContext } from '../../runtime/rpc/core'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { forkAgentCaller } from '../agent-send-caller/agent-send-caller'
import { forkRequirePairingPerson } from '../pairing-person/pairing-person-gate'
import { forkChatLabel } from '../pairing-person/person-ask-names'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import { forkNamedChatMayCall } from '../session-caller/session-caller-process'

const COMMAND = 'orca agent restart'

type CallerContext = Pick<
  RpcContext,
  | 'caller'
  | 'orchestrationCaller'
  | 'clientKind'
  | 'clientCapabilities'
  | 'runtime'
  | 'forkSocketCallerPid'
  | 'forkSocketPeerPid'
  | 'forkCallerSpawnToken'
>

/** The chat the agent says it runs in (a paired computer's names none here), by its session id when
 *  this host has it; null when its process is known to run elsewhere. */
async function callingChat(
  ctx: CallerContext,
  callerSessionId: string | undefined
): Promise<string | null> {
  if (!callerSessionId || ctx.caller?.kind === 'paired-device') {
    return null
  }
  const resolved = await resolveAgentConversation(ctx.runtime.parts.host, callerSessionId).catch(
    () => null
  )
  const sessionId = resolved?.kind === 'chat' ? resolved.record.sessionId : callerSessionId
  return (await forkNamedChatMayCall(ctx, sessionId, FORK_AGENT_RESTART_METHOD)) ? sessionId : null
}

/** Null lets the restart go; a result refuses it before anything stops. Throws a person's refusal. */
export async function forkAgentRestartAdmit(
  ctx: CallerContext,
  params: ForkAgentRestartParams,
  sessionId: string
): Promise<ForkAgentRestartResult | null> {
  const agent = await forkAgentCaller(ctx, params)
  if (!agent) {
    return null
  }
  const paused = forkPauseAllRefusal()
  if (paused) {
    return {
      restarted: false,
      sessionId,
      reason: 'paused',
      message: `Pause all is on, and ${agent} ran \`${COMMAND}\`: an agent's restart starts no agent while everything is paused. ${paused} Nothing was stopped or started.`
    }
  }
  const asking = await callingChat(ctx, params.callerAgentSessionId)
  if (asking === sessionId) {
    return null
  }
  await forkRequirePairingPerson(
    ctx,
    'agent-restart',
    {
      agentMarker: params.callerAgentMarker,
      terminalHandle: params.callerTerminalHandle,
      transportAgent: agent,
      agentSessionId: asking ?? undefined,
      reason: params.callerReason
    },
    '',
    // BAD-1746: the chat by its bot and title; its id on the question's secondary line.
    { label: (await forkChatLabel(ctx.runtime, sessionId)) ?? 'a chat', id: sessionId }
  )
  return null
}
