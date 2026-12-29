// BAD-904, FORK.md "Custom ACP agents": a bot on a custom agent often answers a question or handoff
// in its final message and never runs `orca orchestration reply`. When its turn ends, that message
// is sent as the reply, as the CLI reply would, so the asker is not told the bot gave no answer.
import { isQuietBotResult } from '../../../shared/bot-quiet-result'
import { CUSTOM_ACP_AGENT } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import { structuredAgentSessionTurnReply } from '../../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { runtimeBotGroups } from '../../bots/groups/bot-group-runtime'
import { awaitsAnswer } from '../../bots/requests/bot-request-policy'
import { requireStructuredHost } from '../../bots/chats/bot-chat-session'
import { endedChatTurnRow } from '../../external-conversations/external-conversation-turn-opener'
import {
  chatTurnRunning,
  type ChatStateReader
} from '../../native-chat/agent-session-wire/observations/chat-turn-running'
import { liveLineageSession } from '../../runtime/orchestration/mailbox/questions/question-party-facts'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { resolveReplyRecipient } from '../../runtime/rpc/methods/orchestration/messaging/recipient-routing'
import { serviceReplyAddress } from '../service-reply/service-reply-route'
import { resolveTerminalAgentRecipient } from '../../runtime/rpc/methods/orchestration/messaging/session-recipient'

// Loaded on first use: both modules call this one's hooks, so a static import would be a cycle
// (BAD-1642). By the time a turn ends both are loaded, as they serve the reply method.
async function replyWriter() {
  const [{ groupAnswerTurn }, { storeMailReply }] = await Promise.all([
    import('../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'),
    import('../../runtime/rpc/methods/orchestration/messaging/reply-mail-store')
  ])
  return { groupAnswerTurn, storeMailReply }
}

/** Requests the turn took that still wait on an answer, to a plain local mailbox: a paired
 *  computer's or a remote Run's request keeps its own reply route. */
function openRequests(runtime: OrcaRuntimeService, requestIds: readonly string[]): string[] {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  return requestIds.filter((id) => {
    const request = db.botRequests.getBotRequest(id)
    const outcome = db.botRequestOutcomes.getBotRequestOutcome(id)
    const original = db.inbox.getMessageById(id)
    return (
      request &&
      original &&
      awaitsAnswer(request.purpose) &&
      (outcome === null || outcome === 'unanswered') &&
      !db.peerMail.getPeerMailMessage(id) &&
      db.runs.getRun(original.run_id)?.home_database !== 'remote'
    )
  })
}

/** The bot's answer in a turn: its last prose after its last tool call; empty when quiet. */
async function finalMessageOf(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string
): Promise<string> {
  const host = await requireStructuredHost(runtime)
  const reads = await host.journalReads(sessionId)
  const { snapshot } = await reads.operationWindow({
    turnIds: [turnId],
    itemIds: [turnId],
    anchorsOnly: true,
    withoutToolOutput: true
  })
  const turnItemId = endedChatTurnRow(snapshot.items, turnId)?.itemId
  const { botProse } = turnItemId
    ? structuredAgentSessionTurnReply(snapshot.items, turnItemId)
    : { botProse: '' }
  return isQuietBotResult(botProse) ? '' : botProse.trim()
}

/** Sends a custom agent's final message as the reply to each request its ended turn took that is
 *  still unanswered. Never throws: a request left alone is told as before. */
export async function forkCustomAcpAnswerFromFinal(
  runtime: OrcaRuntimeService,
  sessionId: string,
  turnId: string,
  requestIds: readonly string[]
): Promise<void> {
  try {
    const open = openRequests(runtime, requestIds)
    const host = open.length > 0 ? await requireStructuredHost(runtime) : null
    if (!host || host.deps.store.getRecord(sessionId)?.provider !== CUSTOM_ACP_AGENT) {
      return
    }
    const body = await finalMessageOf(runtime, sessionId, turnId)
    if (!body) {
      return
    }
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const { groupAnswerTurn, storeMailReply } = await replyWriter()
    for (const id of openRequests(runtime, open)) {
      const original = db.inbox.getMessageById(id)
      if (!original) {
        continue
      }
      // BAD-1093: a service's request goes to the bot chat it named; with none, the final message stays in the chat.
      const serviceReply = await serviceReplyAddress(runtime, original).catch(() => undefined)
      if (serviceReply === undefined) {
        continue
      }
      const originalFrom = serviceReply ?? original.from_handle
      const recipient = resolveReplyRecipient({
        runtime,
        db,
        originalFrom,
        originalRunId: original.run_id,
        terminalRecipient: await resolveTerminalAgentRecipient(originalFrom)
      })
      const answerTurn = await groupAnswerTurn(runtime, original, sessionId, body)
      const reply = storeMailReply(
        runtime,
        original,
        recipient,
        original.to_handle,
        body,
        answerTurn,
        (messageId) => {
          if (answerTurn) {
            runtimeBotGroups(runtime).store.bindPeerMail(messageId, answerTurn.operationId)
          }
        }
      )
      runtime.parts.mail.notifyMessageArrived(reply.to_handle, reply.type)
    }
  } catch (error) {
    console.warn('[custom-acp] could not send the final message as the reply', error)
  }
}

/** The question reconciler's side of the same answer: before it words a notice for a taker that
 *  stopped, a custom agent's finished turn answers the questions it took, so the asker is never
 *  told "ended without answering" while the final message is the answer. A running or failed turn
 *  is left alone, and a turn with no prose still gets its notice. */
export async function forkCustomAcpAnswerBeforeNotice(
  runtime: OrcaRuntimeService,
  taker: string,
  messageIds: readonly string[],
  readChat: ChatStateReader | undefined
): Promise<void> {
  if (!taker.startsWith('session:') || !readChat) {
    return
  }
  try {
    const sessionId = liveLineageSession(taker.slice('session:'.length))
    const state = await readChat(sessionId)
    const latest = state?.latestRequest
    if (!state || !latest || chatTurnRunning(state) || latest.outcome === 'failure') {
      return
    }
    await forkCustomAcpAnswerFromFinal(runtime, sessionId, latest.id, messageIds)
  } catch (error) {
    console.warn('[custom-acp] could not answer a held question before its notice', error)
  }
}
