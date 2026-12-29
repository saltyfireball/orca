// Fork (BAD-1222): a service (`send --as-service`) mails a worker, by `--to dispatch:<id>` or
// `--to orca_session_id:<id> [--on <server>]`, and the worker's answer goes to its `--reply-to` bot chat.
// Mail here is stored with no sender and its route kept in a fork table of the orchestration
// database (created on first use, so upstream's schema stays untouched); mail to another server
// goes as peer mail carried under the reply-to bot's chat, so the answer comes back to that chat.
import type { ForkRuntimeParts } from '../runtime-parts'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PeerMailSender } from '../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import { sessionAddress } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-conversation'
import { runtimeBotChats } from '../../bots/chats/bot-chat-session'
import { botOfAddress } from '../../../shared/bot-roster'
import type { ServiceReplyTo } from './service-reply-to'
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import { forkTableWrite } from '../fork-tables/fork-tables-client'

// The routes live in memory and are written through the fork tables queue (BAD-1645).
const routes = new ForkKeyedTable<string>('serviceMailRoutes.load', (rows) =>
  loadedRows(rows).map((row) => [String(row.message_id), String(row.reply_to)] as const)
)

/** Route writes still landing, by message id. */
const saving = new Map<string, Promise<boolean>>()

/** Hook (send-methods.ts): keeps where the answer to a service's mail to a worker goes. The send
 *  answers after the route is on disk, so an answer that comes after a restart still finds it; a
 *  route that could not be written fails the send. */
export async function forkRecordServiceMailRoute(
  receipt: unknown,
  replyTo: ServiceReplyTo | undefined
): Promise<void> {
  const id = sentMessageId(receipt)
  if (!replyTo || !id) {
    return
  }
  let write = saving.get(id)
  if (!write) {
    if (routes.has(id)) {
      return
    }
    const saved = JSON.stringify(replyTo)
    routes.set(id, saved)
    write = forkTableWrite('serviceMailRoutes.record', [id, saved]).then((landed) => {
      saving.delete(id)
      if (!landed && routes.get(id) === saved) {
        routes.delete(id)
      }
      return landed
    })
    saving.set(id, write)
  }
  if (!(await write)) {
    throw new Error(
      `Where the answer to ${id} goes could not be saved, so a reply to it would be lost. Send it again.`
    )
  }
}

/** The reply-to bot chat a service named for its mail to a worker; null for any other mail. */
export function readServiceMailRoute(messageId: string): ServiceReplyTo | null {
  const saved = routes.get(messageId)
  if (!saved) {
    return null
  }
  try {
    const parsed = JSON.parse(saved) as Partial<ServiceReplyTo>
    return typeof parsed.botId === 'string' && typeof parsed.botName === 'string'
      ? {
          botId: parsed.botId,
          botName: parsed.botName,
          ...(typeof parsed.chat === 'string' ? { chat: parsed.chat } : {})
        }
      : null
  } catch {
    return null
  }
}

function sentMessageId(receipt: unknown): string | undefined {
  if (!receipt || typeof receipt !== 'object' || !('message' in receipt)) {
    return undefined
  }
  const { message } = receipt as { message?: { id?: unknown } }
  return typeof message?.id === 'string' ? message.id : undefined
}

/** Whether `to` names a worker or agent session a service may mail besides a bot. */
export function isServiceWorkerAddress(to: string | undefined): boolean {
  return to !== undefined && /^(dispatch:|orca_session_id:)\S/.test(to)
}

/** The service's sender on the receiving server's card: its name (a bot here shows that bot), never the bot chat that carries it. */
function servicePeerSender(
  runtime: OrcaRuntimeService,
  serviceName: string | undefined
): { sender: PeerMailSender; senderLabel: string } {
  const computer = runtime.parts.host.readMachineName()
  const name = serviceName?.trim()
  const bot = name ? botOfAddress(runtime.parts.bots.records.list(), name) : null
  const shown = bot?.name ?? name ?? `a service on ${computer}`
  return {
    sender: {
      name: shown,
      computer,
      ...(bot ? { bot: { id: bot.id, name: bot.name, avatar: bot.avatar ?? null } } : {})
    },
    senderLabel: `${shown} on ${computer}`
  }
}

/** `send --as-service --on <server>`: the bot chat here that carries the mail and gets its replies,
 *  and the service's name for the card there. Refused without `--reply-to`: a reply from another
 *  server needs a chat here to land in. */
export async function servicePeerMailCaller(
  runtime: OrcaRuntimeService,
  params: { serviceName?: string; to?: string },
  replyTo: ServiceReplyTo | undefined
): Promise<{
  caller: { address: string; paneKey: null }
  sender: PeerMailSender
  senderLabel: string
}> {
  if (!replyTo) {
    throw new OrchestrationError(
      'invalid_argument',
      `A service's mail to another server is answered there, so name the bot chat here that takes the answer: --reply-to bot:<name> [--reply-chat <id>]. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  let chat = replyTo.chat
  if (!chat) {
    await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
    chat = await runtimeBotChats(runtime).withChat(replyTo.botId, 'owner', (sessionId) => sessionId)
  }
  return {
    caller: { address: sessionAddress(chat), paneKey: null },
    ...servicePeerSender(runtime, params.serviceName)
  }
}

/** Hook (remote-owned-route.ts): a service's mail to a worker a paired server runs for this Orca's
 *  Run, with a reply-to bot here. It goes to that worker as `--on` mail would, not as the Run's
 *  coordinator, so its answer comes back to the bot's chat instead of the coordinator's. */
export function isServiceMailToRemoteWorker(
  method: string,
  values: Record<string, unknown>,
  ctx: { orchestrationCaller?: unknown }
): boolean {
  return (
    method === 'orchestration.send' &&
    values.from === undefined &&
    !ctx.orchestrationCaller &&
    typeof values.replyTo === 'string'
  )
}

/** The worker's own address on the server that runs it, from that server's record of its Dispatch. */
export function remoteWorkerAddress(shown: unknown, dispatchId: string, server: string): string {
  const dispatch =
    shown && typeof shown === 'object' && 'dispatch' in shown
      ? (shown as { dispatch?: { assigneeHandle?: unknown } }).dispatch
      : undefined
  const handle = dispatch?.assigneeHandle
  if (typeof handle !== 'string' || handle === '') {
    throw new OrchestrationError(
      'dispatch_inactive',
      `Worker ${dispatchId} on ${server} has no agent to take mail. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  return handle
}

/** The newest Dispatch whose worker is that session here, when it is one. */
export function workerDispatchOfSession(
  db: Pick<OrchestrationDb, 'db'>,
  sessionId: string
): string | null {
  const row = db.db
    .prepare(
      'SELECT id FROM dispatch_contexts WHERE assignee_orca_session_id = ? ORDER BY rowid DESC LIMIT 1'
    )
    .get(sessionId) as { id: string } | undefined
  return row?.id ?? null
}

/** Hook (bot-chat-address.ts): `--to bot:<name> --chat <id>` naming a worker's session, not a chat of that bot. */
export function forkWorkerSessionChatRefusal(
  runtime: ForkRuntimeParts<{ orchestration: 'getOrchestrationDb'; host: 'readMachineName' }>,
  botName: string,
  sessionId: string
): string | null {
  const dispatchId = workerDispatchOfSession(
    runtime.parts.orchestration.getOrchestrationDb(),
    sessionId
  )
  return dispatchId
    ? `${sessionId} is a worker's session on ${runtime.parts.host.readMachineName()}, not a chat of ${botName}. Mail that worker with --to orca_session_id:${sessionId} or --to dispatch:${dispatchId}.`
    : null
}
