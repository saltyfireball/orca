// Fork (BAD-1093): `send --as-service --reply-to bot:<name> [--reply-chat <id>]` is checked when it
// is sent, and the answer to it is routed into that bot's chat when it comes.
import { botOfAddress, parseBotAddress } from '../../../shared/bot-roster'
import { parseOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { botNotFound } from '../../bots/requests/bot-request-policy'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { runtimeBotChats } from '../../bots/chats/bot-chat-session'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botChatAddress } from '../../runtime/rpc/methods/orchestration/messaging/bot-chat-address'
import { sessionAddress } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-conversation'
import { refuse } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { botRequestRecord } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-record'
import { NO_SENDER_ADDRESS } from '../../runtime/rpc/methods/orchestration/messaging/service-sender-snapshot'
import type { ServiceReplyTo } from './service-reply-to'
import { isServiceWorkerAddress, readServiceMailRoute } from './service-worker-mail'

const invalid = (message: string): never => {
  throw new OrchestrationError('invalid_argument', `${message} Nothing was sent.`, {
    effectsApplied: false
  })
}

/** The reply route a service send names, checked before anything is stored; undefined without one. */
export async function serviceReplyToOfSend(
  runtime: OrcaRuntimeService,
  params: { replyTo?: string; replyChat?: string; to?: string; type?: string; on?: string },
  serviceSend: boolean
): Promise<ServiceReplyTo | undefined> {
  const { replyTo, replyChat } = params
  if (replyTo === undefined) {
    return replyChat === undefined
      ? undefined
      : invalid('--reply-chat names the reply-to bot chat, so send it with --reply-to bot:<name>.')
  }
  if (!serviceSend) {
    return invalid(
      "--reply-to routes a service's answer; an agent's answer already comes back to its own chat, so send without it."
    )
  }
  // Fork (BAD-1222): a worker, by its Dispatch or session, takes a service's mail too; mail to
  // another server (`on`) is held to one agent or bot there by the peer send.
  const named =
    params.to !== undefined &&
    (params.on !== undefined ||
      parseBotAddress(params.to) !== null ||
      isServiceWorkerAddress(params.to))
  if (!named) {
    return invalid('--reply-to goes with --to bot:<name>, dispatch:<id> or orca_session_id:<id>.')
  }
  if (params.type !== 'question' && params.type !== 'handoff') {
    return invalid(
      '--reply-to waits on an answer, so send it with --type question or --type handoff.'
    )
  }
  const name = parseBotAddress(replyTo)
  if (name === null) {
    return invalid('--reply-to names a bot: --reply-to bot:<name>.')
  }
  const bots = runtime.parts.bots.records.list()
  const bot = botOfAddress(bots, name)
  if (!bot) {
    // A service send has no --on, so a paired computer's bot is named here as --to would be.
    return refuse(botNotFound(name, bots, runtime.parts.bots.pairedBotRosters.lastRead()))
  }
  if (replyChat === undefined) {
    return { botId: bot.id, botName: bot.name }
  }
  const chat = parseOrcaSessionAddress(await botChatAddress(runtime, replyTo, replyChat))
  return { botId: bot.id, botName: bot.name, ...(chat ? { chat } : {}) }
}

const noRoute = (message: string): never => {
  throw new OrchestrationError('reply_no_route', `${message} No reply was sent.`, {
    effectsApplied: false
  })
}

/** The address an answer to a service's request goes to: the reply-to bot's chat. Null for mail a
 *  service did not send, which keeps its own route; refused when the answer has nowhere to go. */
export async function serviceReplyAddress(
  runtime: OrcaRuntimeService,
  original: MessageRow
): Promise<string | null> {
  if (original.from_handle !== NO_SENDER_ADDRESS) {
    return null
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const record = botRequestRecord(db, original.id)
  // Fork (BAD-1222): a service's mail to a worker keeps its route beside the mail.
  const workerRoute = record ? null : readServiceMailRoute(original.id)
  if (!record && !workerRoute) {
    return null
  }
  const replyTo = record ? record.fromService?.replyTo : workerRoute
  if (!replyTo) {
    return noRoute(
      `${original.id} came from a service outside Orca that gave no --reply-to, so nothing reads a reply to it. Give your answer in your final message, where your owner reads it.`
    )
  }
  if (!runtime.parts.bots.records.list().some((bot) => bot.id === replyTo.botId)) {
    return noRoute(`${replyTo.botName}, which the answer to ${original.id} was to go to, is gone.`)
  }
  if (replyTo.chat) {
    return botOfSession(runtime.parts.bots.records, replyTo.chat)?.id === replyTo.botId
      ? sessionAddress(replyTo.chat)
      : noRoute(
          `${replyTo.botName}'s chat ${replyTo.chat}, which the answer to ${original.id} was to go to, is gone.`
        )
  }
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  return sessionAddress(
    await runtimeBotChats(runtime).withChat(replyTo.botId, 'owner', (sessionId) => sessionId)
  )
}
