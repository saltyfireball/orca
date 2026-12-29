// BAD-1508 (FORK.md "Restart a chat's agent"): `fork.agent.restart`, behind `orca agent restart`
// and the chat menu's Restart agent, and `fork.agent.programCheck`, behind the chat's old-code
// notice. Both pass the chat gate (a bot that left a group room cannot restart its session there).
import { defineMethod, type RpcContext } from '../../core'
import {
  FORK_AGENT_PROGRAM_CHECK_METHOD,
  FORK_AGENT_RESTART_METHOD,
  ForkAgentProgramCheckParams,
  ForkAgentRestartParams,
  type ForkAgentProgramCheckResult,
  type ForkAgentRestartResult
} from '../../../../../shared/fork/agent-restart'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import {
  checkForkChatAgentProgram,
  restartForkChatAgent
} from '../../../../fork/agent-restart/agent-restart'
import { forkAgentRestartAdmit } from '../../../../fork/agent-restart/agent-restart-caller'
import {
  ensureStructuredHostInstalled,
  requireStructuredSessionHost
} from '../structured-sessions/creation/structured-agent-session-gate'

/** The chat's own session ID as typed (the chat menu), else an Orca session ID (the CLI). */
async function chatSessionId(
  ctx: RpcContext,
  id: string
): Promise<{ sessionId: string } | { refused: ForkAgentRestartResult }> {
  await ensureStructuredHostInstalled(ctx)
  if (getStructuredAgentSessionHost()?.deps.store.getRecord(id)) {
    return { sessionId: id }
  }
  const resolved = await resolveAgentConversation(ctx.runtime.parts.host, id)
  return resolved.kind === 'chat'
    ? { sessionId: resolved.record.sessionId }
    : { refused: { restarted: false, reason: 'not-a-chat' } }
}

export const FORK_AGENT_RESTART_METHODS = [
  defineMethod({
    name: FORK_AGENT_RESTART_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkAgentRestartParams,
    handler: async (params, ctx): Promise<ForkAgentRestartResult> => {
      const chat = await chatSessionId(ctx, params.id)
      if ('refused' in chat) {
        return chat.refused
      }
      const host = requireStructuredSessionHost(ctx, chat.sessionId)
      // BAD-1541: an agent restarts its own chat; another's asks a person; Pause all holds it.
      const refused = await forkAgentRestartAdmit(ctx, params, chat.sessionId)
      return refused ?? restartForkChatAgent(host, chat.sessionId)
    }
  }),
  defineMethod({
    name: FORK_AGENT_PROGRAM_CHECK_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkAgentProgramCheckParams,
    handler: async (params, ctx): Promise<ForkAgentProgramCheckResult> => {
      const host = requireStructuredSessionHost(ctx, params.sessionId, true)
      return {
        sessionId: params.sessionId,
        stale: await checkForkChatAgentProgram(host, params.sessionId)
      }
    }
  })
] as const
