import { defineMethod } from '../../core'
import {
  AgentListParams,
  AgentReadParams,
  AgentSendParams,
  AgentShowParams,
  AgentWaitParams
} from '../../../../../shared/rpc-contract/agent-conversation-params'
import type {
  AgentListResult,
  AgentReadResult,
  AgentSendResult,
  AgentShowResult,
  AgentWaitResult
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
import { sendToAgentConversation } from '../../../agent-conversations/agent-conversation-send'
import { waitForAgentSend } from '../../../agent-conversations/agent-conversation-wait'
import { forkWaitForAgentSendSettled } from '../../../../fork/agent-wait-settled/agent-wait-settled'
import type { ForkAgentWaitSettledResult } from '../../../../../shared/fork/agent-wait-settled'
import { forkAgentWaitWithMcpDown } from '../../../../fork/mcp-down/mcp-down-hooks'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

// Listing reads every workspace's open agents, so no workspace page may hide one.
const AGENT_LIST_WORKTREE_LIMIT = 10_000

/** `orca agent list/show/read/send/wait`: agents by their Orca session ID. Only `send` writes: one
 *  message into a chat, kept under its request ID; the rest never send to, start or wake an agent. */
export const AGENT_CONVERSATION_METHODS = [
  defineMethod({
    name: 'agent.list',
    permission: 'workspace',
    share: 'not-shared',
    // Agent ids, chat records and transcripts live on the host that runs the agent.
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: AgentListParams,
    handler: async (params, { runtime }): Promise<AgentListResult> => {
      const list = projectAgentConversationList(
        await runtime.parts.overview.getWorktreePs(
          AGENT_LIST_WORKTREE_LIMIT,
          true,
          false,
          params.worktreeId,
          {
            agentInventory: true
          }
        ),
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
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentShowParams,
    handler: async (params, { runtime }): Promise<AgentShowResult> => {
      const resolved = await resolveAgentConversation(runtime.parts.host, params.id)
      return {
        orcaSessionId: resolved.orcaSessionId,
        kind: resolved.kind,
        // Fork (BAD-1222): a worker's session names its Dispatch and coordinator.
        places: await forkAgentRowsWithLimitStop(
          forkAgentRowsWithWorker(
            runtime,
            resolved.orcaSessionId,
            forkAgentRowsWithCommandGuards(
              await agentConversationPlaces(runtime, runtime.parts.sessions, resolved)
            )
          )
        )
      }
    }
  }),
  defineMethod({
    name: 'agent.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentReadParams,
    handler: async (params, ctx): Promise<AgentReadResult & ForkAgentReadPlace> => {
      const resolved = await resolveAgentConversation(ctx.runtime.parts.host, params.id)
      const read = await readAgentConversation(ctx, resolved, params)
      return { ...read, ...(await forkAgentReadPlace(ctx.runtime, resolved)) }
    }
  }),
  defineMethod({
    name: 'agent.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentSendParams,
    handler: async (params, ctx): Promise<AgentSendResult> => sendToAgentConversation(ctx, params)
  }),
  defineMethod({
    name: 'agent.wait',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentWaitParams,
    // Fork (BAD-1828): `until: settled` waits for the chat, its workers and their reports' turns.
    // BAD-1877: either answer names the MCP servers the chat runs without.
    handler: async (params, ctx): Promise<AgentWaitResult | ForkAgentWaitSettledResult> =>
      forkAgentWaitWithMcpDown(
        params.until === 'settled'
          ? forkWaitForAgentSendSettled(ctx, params)
          : waitForAgentSend(ctx, params)
      )
  })
]
