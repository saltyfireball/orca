import { SHARE_BY_ENVELOPE_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
import { defineMethod } from '../../../core'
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
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import { forkRefuseAgentApprovalAnswer } from '../../../../../fork/pairing-person/agent-approval-answer'
import { forkChatPermissionWidenPerson } from '../../../../../fork/pairing-person/chat-permission-person'
import { forkRefuseAgentFormAnswer } from '../../../../../fork/mcp-forms/mcp-form-person'
import { RespondToQuestionParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-question-params'

export const STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS = [
  defineMethod({
    name: 'agentSession.respondToApproval',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: RespondParams,
    handler: async (params, ctx) => {
      // Fork (BAD-1393): an agent's orca CLI does not answer an approval card.
      forkRefuseAgentApprovalAnswer(ctx)
      return requireSessionHost(ctx, params.envelope.sessionId).respondToPrompt(callerFor(ctx), {
        ...params,
        kind: 'approval'
      })
    }
  }),
  defineMethod({
    name: 'agentSession.respondToQuestion',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: RespondToQuestionParams,
    handler: async (params, ctx) => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      // Fork (BAD-1864): an agent's orca CLI does not answer an MCP server's form.
      await forkRefuseAgentFormAnswer(ctx, () =>
        host.approvalPrompt(params.envelope.sessionId, params.itemId)
      )
      return host.respondToPrompt(callerFor(ctx), { ...params, kind: 'question' })
    }
  }),
  defineMethod({
    name: 'agentSession.setOption',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: SetOptionParams,
    handler: async (params, ctx) => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      // Fork (BAD-1822): a wider permission mode from an agent waits for a person.
      await forkChatPermissionWidenPerson(
        ctx,
        host.deps.store.getRecord(params.envelope.sessionId),
        params
      )
      return host.setOption(
        { ...callerFor(ctx), readsOptionsWithoutModel: clientReadsOptionsWithoutModel(ctx) },
        params
      )
    }
  }),
  defineMethod({
    name: 'agentSession.setTargetSelection',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    params: SetTargetSelectionParams,
    handler: async (params, ctx) => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      if (params.targetSelection !== null && isAgentSessionProviderSwitchReleased()) {
        requireStructuredAgentAudience(ctx, params.targetSelection.agent)
      }
      return host.mutations.setTargetSelection(callerFor(ctx), params)
    }
  })
]
