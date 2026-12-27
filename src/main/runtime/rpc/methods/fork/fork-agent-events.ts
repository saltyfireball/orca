// BAD-1126 (FORK.md "Agent event feed"): `fork.agent.events`, behind `orca agent events`. A read of
// what `agent read` reads (who finished, asked or failed, and their last words), so the same
// permission; not on the phone's method list.
import { defineMethod } from '../../core'
import {
  FORK_AGENT_EVENTS_METHOD,
  ForkAgentEventsParams,
  type ForkAgentEventsResult
} from '../../../../../shared/fork/agent-event-feed'
import { AGENT_CONVERSATION_REFUSAL_CODES } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import { activeAgentEventFeed } from '../../../../fork/agent-events/agent-event-feed'
import { AgentConversationRefusal } from '../../../agent-conversations/agent-conversation-refusal'

/** BAD-1112: `--wait` calls held open at once on this host; the rest are refused, not queued. */
export const AGENT_EVENTS_MAX_WAITERS = 32
let waiters = 0

export const FORK_AGENT_EVENT_METHODS = [
  defineMethod({
    name: FORK_AGENT_EVENTS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkAgentEventsParams,
    handler: async (params, ctx): Promise<ForkAgentEventsResult> => {
      const feed = activeAgentEventFeed()
      if (!feed) {
        throw new AgentConversationRefusal(
          AGENT_CONVERSATION_REFUSAL_CODES.unavailable,
          "This Orca host's automations are not running yet, so it has no agent event feed. Try again in a moment."
        )
      }
      if (!params.waitSeconds) {
        return feed.wait(params, ctx.signal)
      }
      if (waiters >= AGENT_EVENTS_MAX_WAITERS) {
        throw new AgentConversationRefusal(
          AGENT_CONVERSATION_REFUSAL_CODES.unavailable,
          `This Orca host already holds ${AGENT_EVENTS_MAX_WAITERS} agent event waits open. Try again in a moment, or read without --wait.`
        )
      }
      waiters += 1
      try {
        return await feed.wait(params, ctx.signal)
      } finally {
        waiters -= 1
      }
    }
  })
] as const
