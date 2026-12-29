import { SHARE_BY_ENVELOPE_SESSION } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'
import { typedByOf } from '../../../callers/rpc-caller-typed-by'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { clientReadsOptionsWithoutModel } from '../structured-agent-session-policy'
import {
  requireStructuredAgentAudience,
  requireStructuredSessionHost as requireSessionHost,
  structuredCallerFor as callerFor
} from '../creation/structured-agent-session-gate'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  RespondParams,
  SetOptionParams,
  SetTargetSelectionParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { forkRefuseAgentApprovalAnswer } from '../../../../../fork/pairing-person/agent-approval-answer'
import {
  forkChatPermissionWidenPerson,
  forkPermissionChangeAsksPerson
} from '../../../../../fork/pairing-person/chat-permission-person'
import { forkRefuseAgentFormAnswer } from '../../../../../fork/mcp-forms/mcp-form-person'
import { RespondToQuestionParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function requirePersonInteractionCaller(ctx: RpcContext, action: string): void {
  if (!isPersonRpcCaller(ctx) || ctx.orchestrationCaller !== undefined) {
    throw new InvalidArgumentError(`Only a person using Orca desktop or mobile can ${action}.`)
  }
}

export const STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS = [
  defineMethod({
    name: 'agentSession.respondToApproval',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RespondParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.respondToApproval']> => {
      // Fork (BAD-1393): an agent's orca CLI is told a person answers an approval card.
      forkRefuseAgentApprovalAnswer(ctx)
      requirePersonInteractionCaller(ctx, 'answer agent session prompts')
      return requireSessionHost(ctx, params.envelope.sessionId).mutations.respondToPrompt(
        callerFor(ctx),
        {
          ...params,
          kind: 'approval'
        }
      )
    }
  }),
  defineMethod({
    name: 'agentSession.respondToQuestion',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RespondToQuestionParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.respondToQuestion']> => {
      // Fork (BAD-1864): an agent's orca CLI is told an MCP server's form needs a person.
      await forkRefuseAgentFormAnswer(ctx, () =>
        requireSessionHost(ctx, params.envelope.sessionId).reads.approvalPrompt(
          params.envelope.sessionId,
          params.itemId
        )
      )
      requirePersonInteractionCaller(ctx, 'answer agent session prompts')
      return requireSessionHost(ctx, params.envelope.sessionId).mutations.respondToPrompt(
        callerFor(ctx),
        {
          ...params,
          kind: 'question'
        }
      )
    }
  }),
  defineMethod({
    name: 'agentSession.setOption',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: SetOptionParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.setOption']> => {
      // Fork (BAD-1822): an agent's wider permission mode waits for a person instead of failing.
      if (
        params.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID &&
        !forkPermissionChangeAsksPerson(ctx)
      ) {
        requirePersonInteractionCaller(ctx, 'change agent session permission mode')
      }
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      await forkChatPermissionWidenPerson(
        ctx,
        host.deps.store.getRecord(params.envelope.sessionId),
        params
      )
      return host.mutations.setOption(
        { ...callerFor(ctx), readsOptionsWithoutModel: clientReadsOptionsWithoutModel(ctx) },
        params
      )
    }
  }),
  defineMethod({
    name: 'agentSession.setTargetSelection',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: SetTargetSelectionParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.setTargetSelection']> => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      if (params.targetSelection !== null && isAgentSessionProviderSwitchReleased()) {
        requireStructuredAgentAudience(ctx, params.targetSelection.agent)
      }
      return host.mutations.setTargetSelection(callerFor(ctx), {
        ...params,
        typedBy: typedByOf(ctx)
      })
    }
  })
]
