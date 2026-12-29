// `orca chat continue` (FORK.md, BAD-1266): what a chat's own Continue does for a turn its usage
// limit stopped, from the CLI, optionally after an account move or a model switch. The send is the
// chat's usage-limit continuation, through the same client send the button's goes through, so the
// mail held behind the stopped turn goes once the continue's turn ends, as after the button.
// BAD-1439: run by an agent (BAD-1390's caller test), the Continue is the agent's, not the person's:
// it carries the agent as its sender (so a chat the agent guards paused stays paused), is refused
// while Pause all is on or the chat is a paused bot's own, and may not move the account or switch
// the model, which take a person.
import { structuredAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  ForkChatContinueParams,
  ForkChatContinueResult
} from '../../../shared/fork/limit-stop'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { resolveAgentConversation } from '../../runtime/agent-conversations/agent-conversation-address'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { RpcContext } from '../../runtime/rpc/core'
import { sendStructuredAgentSessionForClient } from '../../runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-send-compatibility'
import {
  ensureStructuredHostInstalled,
  requireStructuredCleanupHost,
  requireStructuredSessionHost,
  structuredCallerFor
} from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { clientReadsOptionsWithoutModel } from '../../runtime/rpc/methods/structured-sessions/structured-agent-session-policy'
import { claudeAccountMoveService } from '../claude-account-move/claude-account-move-host'
import { readHeldMessageCount, readLimitStopCut } from './limit-stop-read'
import {
  forkAgentCaller,
  forkAgentMessage,
  forkAgentPauseAllLine,
  forkAgentPausedBotLine
} from '../agent-send-caller/agent-send-caller'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'

const COMMAND = 'orca chat continue'
const NOT_ATTACHED = 'the chat is not attached on this host right now; open it and try again'

function fenceOf(host: StructuredAgentSessionHost, sessionId: string): number | undefined {
  return host.deps.store.getConversation(sessionId)?.currentFence
}

async function moveAccount(
  sessionId: string,
  accountId: string | null
): Promise<{ label: string } | { refused: string }> {
  const service = claudeAccountMoveService()
  const moved = (await service.move({ accountId, sessionId })).results[0]
  if (!moved || (moved.status !== 'moved' && moved.status !== 'unchanged')) {
    return { refused: moved?.reason ?? moved?.status ?? 'not-found' }
  }
  return { label: service.which({ sessionId }).sessions[0]?.accountLabel ?? String(accountId) }
}

async function switchModel(
  ctx: RpcContext,
  sessionId: string,
  model: string
): Promise<string | null> {
  const fence = fenceOf(requireStructuredCleanupHost(ctx), sessionId)
  if (fence === undefined) {
    return NOT_ATTACHED
  }
  const fields = { key: 'model', value: model }
  const result = await requireStructuredSessionHost(ctx, sessionId).mutations.setOption(
    { ...structuredCallerFor(ctx), readsOptionsWithoutModel: clientReadsOptionsWithoutModel(ctx) },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId,
          fields
        })
      },
      ...fields
    }
  )
  return result.ok ? null : result.refusal.message
}

export async function forkChatContinue(
  params: ForkChatContinueParams,
  ctx: RpcContext
): Promise<ForkChatContinueResult> {
  const agent = await forkAgentCaller(ctx, params)
  if (agent) {
    const paused = forkPauseAllRefusal()
    if (paused) {
      return {
        continued: false,
        reason: 'paused',
        detail: forkAgentPauseAllLine(agent, COMMAND, paused)
      }
    }
    if (params.accountId !== undefined || params.model) {
      return {
        continued: false,
        reason: 'needs-person',
        detail: `${agent} ran \`${COMMAND}\` with ${params.model ? '--model' : '--account'}: moving a chat to another account or model takes a person. Continue it without those options, or ask the user to run the command in their own terminal. Nothing was changed or sent.`
      }
    }
  }
  const resolved = await resolveAgentConversation(ctx.runtime.parts.host, params.id)
  if (resolved.kind !== 'chat') {
    return { continued: false, reason: 'not-a-chat' }
  }
  const sessionId = resolved.record.sessionId
  const botPaused = agent ? forkAgentPausedBotLine(ctx.runtime, sessionId, agent, COMMAND) : null
  if (botPaused) {
    return { continued: false, sessionId, reason: 'paused', detail: botPaused }
  }
  await ensureStructuredHostInstalled(ctx)
  const host = requireStructuredCleanupHost(ctx)
  const cut = await readLimitStopCut(host, sessionId)
  if (!cut) {
    return { continued: false, sessionId, reason: 'not-stopped' }
  }
  const heldMessages = await readHeldMessageCount(host, sessionId)
  let movedTo: string | undefined
  if (params.accountId !== undefined) {
    const moved = await moveAccount(sessionId, params.accountId)
    if ('refused' in moved) {
      return { continued: false, sessionId, reason: 'account-move-failed', detail: moved.refused }
    }
    movedTo = moved.label
  }
  if (params.model) {
    const refused = await switchModel(ctx, sessionId, params.model)
    if (refused) {
      return { continued: false, sessionId, reason: 'model-refused', detail: refused }
    }
  }
  const fence = fenceOf(host, sessionId)
  if (fence === undefined) {
    return { continued: false, sessionId, reason: 'refused', detail: NOT_ATTACHED }
  }
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: mintAgentSessionOperationId(Date.now()),
    expectedRuntimeFence: fence,
    body: agent
      ? (await forkAgentMessage(ctx, params, agent, COMMAND))(
          NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
        )
      : {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
        },
    usageLimitContinuationOfTurnItemId: cut.turnItemId
  })
  // The person's goes as the Continue button's client send; an agent's as the host's own continue
  // does, without the client send's person mark, so the chat reads it by its `from`.
  const result = agent
    ? await requireStructuredSessionHost(ctx, sessionId).send(structuredCallerFor(ctx), mutation)
    : await sendStructuredAgentSessionForClient(mutation, ctx)
  if (!result.ok) {
    return { continued: false, sessionId, reason: 'refused', detail: result.refusal.message }
  }
  return {
    continued: true,
    sessionId,
    heldMessages,
    ...(movedTo !== undefined ? { movedTo } : {}),
    ...(params.model ? { model: params.model } : {})
  }
}
