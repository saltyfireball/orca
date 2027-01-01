// BAD-1094 (FORK.md "Stop a chat's turn from the CLI"): `fork.agent.stop`, behind `orca agent stop`.
// Runs the agentSession.cancel handler itself, so its access check and Stop side effects are the
// button's, not a copy.
import { defineMethod } from '../../core'
import {
  FORK_AGENT_STOP_METHOD,
  ForkAgentStopParams,
  type ForkAgentStopResult
} from '../../../../../shared/fork/agent-chat-stop'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { forkChatStopParams } from '../../../../fork/chat-host-turn-stop'
import { forkStopAskedBy } from '../../../../fork/goal-loop/goal-stop'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD } from '../structured-agent-session-cancel-method'
import { requireStructuredCleanupHost } from '../structured-sessions/creation/structured-agent-session-gate'

export const FORK_AGENT_STOP_METHODS = [
  defineMethod({
    name: FORK_AGENT_STOP_METHOD,
    permission: STRUCTURED_AGENT_SESSION_CANCEL_METHOD.permission,
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkAgentStopParams,
    handler: async (params, ctx): Promise<ForkAgentStopResult> => {
      const resolved = await resolveAgentConversation(ctx.runtime.parts.host, params.id)
      if (resolved.kind !== 'chat') {
        return { stopped: false, reason: 'not-a-chat' }
      }
      const sessionId = resolved.record.sessionId
      const cancel = forkChatStopParams(requireStructuredCleanupHost(ctx), sessionId)
      if (!cancel) {
        return { stopped: false, sessionId, reason: 'not-running' }
      }
      const result = await STRUCTURED_AGENT_SESSION_CANCEL_METHOD.handler(
        forkStopAskedBy(cancel, params),
        ctx
      )
      if (!result.ok) {
        return { stopped: false, sessionId, reason: 'refused', detail: result.refusal.message }
      }
      return result.value.cancelled
        ? { stopped: true, sessionId }
        : { stopped: false, sessionId, reason: 'not-running' }
    }
  })
] as const
