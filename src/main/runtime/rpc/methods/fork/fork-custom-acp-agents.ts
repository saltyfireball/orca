// FORK.md "Custom ACP agents": `orca agent custom ...` and the new-chat menu's custom agents. Each
// host answers from its own settings and env store, so a paired server runs its own agents.
import { defineMethod, InvalidArgumentError } from '../../core'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'
import {
  FORK_CUSTOM_ACP_CHAT_AGENT_METHOD,
  ForkCustomAcpAgentAddParams,
  ForkCustomAcpAgentEnvSetParams,
  ForkCustomAcpAgentEnvUnsetParams,
  ForkCustomAcpAgentRemoveParams,
  ForkCustomAcpAgentsListParams,
  ForkCustomAcpAgentStartChatParams,
  ForkCustomAcpChatAgentParams,
  type ForkCustomAcpChatAgentResult
} from '../../../../../shared/fork/custom-acp-agents/custom-acp-agents-wire'
import {
  addForkCustomAcpAgent,
  CustomAcpAgentError,
  forkCustomAcpAgentRows,
  removeForkCustomAcpAgent,
  setForkCustomAcpAgentEnv,
  startForkCustomAcpChat,
  unsetForkCustomAcpAgentEnv
} from '../../../../fork/custom-acp-agents/custom-acp-agents-service'
import { forkCustomAcpChatAgent } from '../../../../fork/custom-acp-agents/custom-acp-chat-agent'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { forkWithinCallerMode } from '../../../../fork/starter-permission/starter-permission-scope'
import { forkCustomAcpSavePerson } from '../../../../fork/custom-acp-agents/custom-acp-save-person'

const CALLER_KEY = 'trusted-local:fork-custom-acp-agents'

/** A refused request says why, as an invalid argument the CLI prints. */
async function plainly<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw error instanceof CustomAcpAgentError ? new InvalidArgumentError(error.message) : error
  }
}

export const FORK_CUSTOM_ACP_AGENT_METHODS = [
  defineMethod({
    name: 'fork.customAcpAgents.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpAgentsListParams,
    handler: async () => ({ agents: forkCustomAcpAgentRows() })
  }),
  defineMethod({
    name: FORK_CUSTOM_ACP_CHAT_AGENT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpChatAgentParams,
    handler: async ({ sessionId }, ctx): Promise<ForkCustomAcpChatAgentResult> => {
      const host = await requireInstalledStructuredHost(ctx, sessionId, true)
      return { agent: await forkCustomAcpChatAgent(ctx.runtime, host, sessionId) }
    }
  }),
  defineMethod({
    name: 'fork.customAcpAgents.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpAgentAddParams,
    handler: async (params, ctx) => {
      await forkCustomAcpSavePerson(ctx, params, 'add')
      return plainly(async () => ({
        agent: await addForkCustomAcpAgent(ctx.runtime.parts.host.requireStore(), params)
      }))
    }
  }),
  defineMethod({
    name: 'fork.customAcpAgents.remove',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpAgentRemoveParams,
    handler: (params, { runtime }) =>
      plainly(() => removeForkCustomAcpAgent(runtime.parts.host.requireStore(), params.name))
  }),
  // BAD-1252: change only some of a saved agent's variables; the result carries names only.
  defineMethod({
    name: 'fork.customAcpAgents.envSet',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpAgentEnvSetParams,
    handler: async (params, ctx) => {
      await forkCustomAcpSavePerson(ctx, params, 'env-set')
      return plainly(() =>
        setForkCustomAcpAgentEnv(ctx.runtime.parts.host.requireStore(), params.name, params.env)
      )
    }
  }),
  defineMethod({
    name: 'fork.customAcpAgents.envUnset',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpAgentEnvUnsetParams,
    handler: async (params, ctx) => {
      await forkCustomAcpSavePerson(ctx, params, 'env-unset')
      return plainly(() =>
        unsetForkCustomAcpAgentEnv(ctx.runtime.parts.host.requireStore(), params.name, params.names)
      )
    }
  }),
  defineMethod({
    name: 'fork.customAcpAgents.startChat',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkCustomAcpAgentStartChatParams,
    // BAD-2305: a chat's start runs no wider than that chat; a person's click has no calling chat.
    handler: forkWithinCallerMode((params, { runtime, callerScope }) =>
      plainly(() =>
        startForkCustomAcpChat(runtime, params, {
          callerKey: CALLER_KEY,
          person: callerTabPerson(callerScope)
        })
      )
    )
  })
] as const
