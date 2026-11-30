import { defineMethod } from '../../core'
import {
  AgentListParams,
  AgentReadParams,
  AgentShowParams
} from '../../../../../shared/rpc-contract/agent-conversation-params'
import type {
  AgentListResult,
  AgentReadResult,
  AgentShowResult
} from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import {
  agentConversationPlaces,
  projectAgentConversationList
} from '../../../agent-conversations/agent-conversation-list'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { readAgentConversation } from '../../../agent-conversations/agent-conversation-read'
import { forkAgentRowsWithCommandGuards } from '../../../../fork/command-guards/command-guards-agent-rows'
import { forkAgentRowsWithWorker } from '../../../../fork/service-reply/agent-worker-rows'
import { forkAgentRowsWithLimitStop } from '../../../../fork/limit-stop/limit-stop-read'
import { forkAgentReadPlace } from '../../../../fork/agent-read-place/agent-read-place'
import type { ForkAgentReadPlace } from '../../../../../shared/fork/agent-read-place'

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** `orca agent list/show/read`: agents by their Orca session ID, chats and terminals alike.
 *  Read-only: none of these sends to, starts or wakes an agent. */
export const AGENT_CONVERSATION_METHODS = [
  defineMethod({
    name: 'agent.list',
    permission: 'workspace',
    params: AgentListParams,
    handler: async (params, { runtime }): Promise<AgentListResult> => {
      const list = projectAgentConversationList(
        await runtime.getWorktreePs(AGENT_LIST_WORKTREE_LIMIT, true, false, params.worktreeId),
        params
      )
      // Fork (BAD-1266): a chat stopped at its usage limit says so.
      return {
        ...list,
        agents: await forkAgentRowsWithLimitStop(forkAgentRowsWithCommandGuards(list.agents))
      }
    }
  }),
  defineMethod({
    name: 'agent.show',
    permission: 'workspace',
    params: AgentShowParams,
    handler: async (params, { runtime }): Promise<AgentShowResult> => {
      const resolved = await resolveAgentConversation(runtime, params.id)
      return {
        orcaSessionId: resolved.orcaSessionId,
        kind: resolved.kind,
        // Fork (BAD-1222): a worker's session names its Dispatch and coordinator.
        places: await forkAgentRowsWithLimitStop(
          forkAgentRowsWithWorker(
            runtime,
            resolved.orcaSessionId,
            forkAgentRowsWithCommandGuards(await agentConversationPlaces(runtime, resolved))
          )
        )
      }
    }
  }),
  defineMethod({
    name: 'agent.read',
    permission: 'workspace',
    params: AgentReadParams,
    handler: async (params, ctx): Promise<AgentReadResult & ForkAgentReadPlace> => {
      const resolved = await resolveAgentConversation(ctx.runtime, params.id)
      const read = await readAgentConversation(ctx, resolved, params)
      return { ...read, ...(await forkAgentReadPlace(ctx.runtime, resolved)) }
    }
  })
]
