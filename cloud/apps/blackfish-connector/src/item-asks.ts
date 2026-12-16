// BAD-1896. Item asks (item-ask-messages.ts): a bot item's question, synced by its host to the Slack
// thread the item came from as one card per cycle (POST /v1/connector/item-asks), revised in place
// and retired when the host says so. A one-question card offers its options as buttons; a press by
// someone who may ask the bot (Slack interactivity at /webhooks/slack/interactions) comes back to
// the host as an item_answer delivery, once per card.
import { z } from 'zod'
import {
  ConnectorItemAskSyncRequestSchema,
  CONNECTOR_ITEM_ASK_LIMITS,
  type ConnectorItemAskContent,
  type ConnectorItemAskSyncRequest
} from '../../../packages/connector-contract/src/item-ask-messages'
import { hostedBot } from './bots'
import { listenersFor, threadOf } from './conversations'
import { sha256Base64Url } from './crypto'
import { installation, type HostIdentity } from './directory'
import { sourceUrl, type Env } from './env'
import { json, refuse } from './http'
import { accountsIn } from './links'
import { call, PostUnavailable, postToken } from './posting'
import { ensureSchema } from './schema'

export const ITEM_ASK_ACTION = 'item_ask'

type Row = {
  host_id: string
  bot_id: string
  item_uid: string
  account_id: string
  cycle: number
  revision: number
  ask_event_id: number
  state: string
  conversation: string
  team_id: string
  channel: string
  thread_ts: string
  message_ts: string | null
  content: string
  title: string
  item_number: number
  answered: number
}

/** The one question a card can answer with a button press, or null. */
function pressable(content: ConnectorItemAskContent) {
  if (content.mode !== 'structured' || content.questions.length !== 1) return null
  const question = content.questions[0]!
  return question.multi || question.options.length === 0 ? null : question
}

function card(itemNumber: number, title: string, content: ConnectorItemAskContent, closed: string | null) {
  const head = `*Item #${itemNumber}: ${title}*`
  const body =
    content.mode === 'prose'
      ? content.text
      : content.questions
          .map((question, index) => {
            const options = question.options.map((option, at) => `  ${at + 1}. ${option.label}${at === question.recommended ? ' (recommended)' : ''}${option.detail ? `: ${option.detail}` : ''}`)
            return [`${content.questions.length > 1 ? `${index + 1}. ` : ''}${question.prompt}`, ...options].join('\n')
          })
          .join('\n\n')
  const text = `${head}\n${body}`.slice(0, 2900)
  const blocks: unknown[] = [{ type: 'section', text: { type: 'mrkdwn', text } }]
  const question = pressable(content)
  if (closed) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: closed }] })
  } else if (question) {
    blocks.push({
      type: 'actions',
      elements: question.options.map((option, index) => ({
        type: 'button',
        action_id: `${ITEM_ASK_ACTION}:${index}`,
        text: { type: 'plain_text', text: option.label.slice(0, 75) },
        value: String(index),
        ...(index === question.recommended ? { style: 'primary' } : {})
      }))
    })
  } else {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: 'Answer in Orca, or reply in this thread.' }] })
  }
  return { text, blocks }
}

const CLOSED_WORDS: Record<string, string> = {
  answered: 'Answered.',
  continue_in_orca: 'Continued in Orca.',
  done: 'Done.',
  canceled: 'Canceled.',
  moved_on: 'Moved on.'
}

async function slackCall(env: Env, teamId: string, method: string, body: Record<string, unknown>): Promise<{ ts?: string }> {
  const token = await postToken(env, 'slack', teamId)
  return call(
    `${sourceUrl(env, 'slackApi')}/api/${method}`,
    { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) },
    z.object({ ok: z.literal(true), ts: z.string().optional() })
  )
}

const answer = (status: string, request: { cycle: number; revision: number }, extra: Record<string, unknown> = {}) =>
  json({ status, cycle: request.cycle, revision: request.revision, ...extra })

/** POST /v1/connector/item-asks, from the host bound to the item's Slack thread. */
export async function syncItemAsk(env: Env, host: HostIdentity, body: <T extends z.ZodType>(schema: T) => Promise<z.infer<T> | Response>): Promise<Response> {
  const request = await body(ConnectorItemAskSyncRequestSchema)
  if (request instanceof Response) return request
  const thread = await threadOf(env.DB, 'slack', request.conversation.externalId)
  if (!thread || thread.hostId !== host.hostId || thread.target.source !== 'slack') {
    return refuse(409, 'not_this_hosts_thread')
  }
  if (!(await hostedBot(env.DB, host.hostId, request.botId))) {
    return refuse(404, 'unknown_bot')
  }
  await ensureSchema(env.DB)
  const row = await env.DB.prepare('SELECT * FROM item_asks WHERE host_id = ? AND bot_id = ? AND item_uid = ?').bind(host.hostId, request.botId, request.itemUid).first<Row>()
  const older = row && (request.cycle < row.cycle || (request.cycle === row.cycle && request.revision < row.revision))
  if (older) {
    return answer('stale', request)
  }
  try {
    return request.state === 'open' ? await openAsk(env, host, request, row, thread.target) : await retireAsk(env, request, row)
  } catch (error) {
    if (error instanceof PostUnavailable) {
      return answer('failed', request, { error: error.message.slice(0, CONNECTOR_ITEM_ASK_LIMITS.maxPromptChars) })
    }
    throw error
  }
}

async function openAsk(
  env: Env,
  host: HostIdentity,
  request: Extract<ConnectorItemAskSyncRequest, { state: 'open' }>,
  row: Row | null,
  target: { teamId: string; channel: string; threadTs: string }
): Promise<Response> {
  if (row && row.cycle === request.cycle && row.revision === request.revision) {
    return row.state === 'open' ? answer('posted', request, row.message_ts ? { receiptId: row.message_ts } : {}) : answer('retired', request)
  }
  // A newer cycle waits for the open one to be retired first.
  if (row && row.state === 'open' && row.cycle !== request.cycle) {
    return answer('active_cycle_conflict', request)
  }
  const shown = card(request.itemNumber, request.title, request.content, null)
  let ts = row && row.cycle === request.cycle ? row.message_ts : null
  if (ts && row?.state === 'open') {
    await slackCall(env, target.teamId, 'chat.update', { channel: target.channel, ts, ...shown })
  } else {
    ts = (await slackCall(env, target.teamId, 'chat.postMessage', { channel: target.channel, thread_ts: target.threadTs, ...shown })).ts ?? null
  }
  await env.DB.prepare(
    `INSERT INTO item_asks (host_id, bot_id, item_uid, account_id, cycle, revision, ask_event_id, state, conversation, team_id, channel, thread_ts, message_ts, content, title, item_number, answered, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT (host_id, bot_id, item_uid) DO UPDATE SET cycle = excluded.cycle, revision = excluded.revision, ask_event_id = excluded.ask_event_id,
       state = 'open', conversation = excluded.conversation, team_id = excluded.team_id, channel = excluded.channel, thread_ts = excluded.thread_ts,
       message_ts = excluded.message_ts, content = excluded.content, title = excluded.title, item_number = excluded.item_number, answered = 0, at = excluded.at`
  )
    .bind(
      host.hostId,
      request.botId,
      request.itemUid,
      host.accountId,
      request.cycle,
      request.revision,
      request.askEventId,
      JSON.stringify(request.conversation),
      target.teamId,
      target.channel,
      target.threadTs,
      ts,
      JSON.stringify(request.content),
      request.title,
      request.itemNumber,
      Date.now()
    )
    .run()
  return answer('posted', request, ts ? { receiptId: ts } : {})
}

async function retireAsk(env: Env, request: Extract<ConnectorItemAskSyncRequest, { state: 'terminal' }>, row: Row | null): Promise<Response> {
  if (!row || row.cycle !== request.cycle) {
    return answer(row && request.cycle > row.cycle ? 'retired' : 'stale', request)
  }
  if (row.state !== 'open') {
    return answer('retired', request)
  }
  if (row.message_ts) {
    const shown = card(row.item_number, row.title, JSON.parse(row.content) as ConnectorItemAskContent, CLOSED_WORDS[request.reason] ?? 'Closed.')
    await slackCall(env, row.team_id, 'chat.update', { channel: row.channel, ts: row.message_ts, ...shown })
  }
  await env.DB.prepare(`UPDATE item_asks SET state = 'retired', revision = ? WHERE host_id = ? AND bot_id = ? AND item_uid = ?`).bind(request.revision, row.host_id, row.bot_id, row.item_uid).run()
  return answer('retired', request)
}

const InteractionSchema = z.object({
  type: z.literal('block_actions'),
  team: z.object({ id: z.string() }),
  user: z.object({ id: z.string(), name: z.string().optional() }),
  channel: z.object({ id: z.string() }),
  message: z.object({ ts: z.string() }),
  trigger_id: z.string().optional(),
  actions: z.array(z.object({ action_id: z.string(), action_ts: z.string().optional() })).min(1)
})

/** A press of a card's button, from Slack interactivity (already verified). How many answers were queued. */
export async function itemAskPress(env: Env, payload: unknown): Promise<number> {
  const press = InteractionSchema.safeParse(payload)
  if (!press.success) return 0
  const { team, user, channel, message, actions } = press.data
  const action = actions[0]!
  const match = new RegExp(`^${ITEM_ASK_ACTION}:(\\d+)$`).exec(action.action_id)
  if (!match) return 0
  await ensureSchema(env.DB)
  const row = await env.DB.prepare(`SELECT * FROM item_asks WHERE team_id = ? AND channel = ? AND message_ts = ? AND state = 'open' AND answered = 0`).bind(team.id, channel.id, message.ts).first<Row>()
  const question = row ? pressable(JSON.parse(row.content) as ConnectorItemAskContent) : null
  const index = Number(match[1])
  if (!row || !question || index >= question.options.length) return 0
  // Only the bot's owner's person there or someone on its Who can ask answers it.
  const bot = await hostedBot(env.DB, row.host_id, row.bot_id)
  if (!bot) return 0
  const accounts = await accountsIn(env.DB, 'slack', team.id, await installation(env.DB, 'slack', team.id))
  const owner = (await listenersFor(env.DB, 'slack', accounts.filter((entry) => entry.accountId === row.account_id))).some((listener) => listener.userIds.includes(user.id))
  const rows = (bot.bot.sharedAppWorkspaces ?? []).filter((entry) => entry.source === 'slack' && entry.workspaceId === team.id)
  const member = rows.some((entry) => entry.members.includes(user.id)) || (rows.length === 0 && bot.bot.members.includes(user.id))
  if (!owner && !member) return 0
  const claimed = await env.DB.prepare(`UPDATE item_asks SET answered = 1 WHERE host_id = ? AND bot_id = ? AND item_uid = ? AND cycle = ? AND answered = 0`).bind(row.host_id, row.bot_id, row.item_uid, row.cycle).run()
  if ((claimed.meta.changes ?? 0) === 0) return 0
  const originConversation = JSON.parse(row.conversation) as { source: 'slack'; externalId: string }
  const conversation = { source: 'slack' as const, externalId: `item:${(await sha256Base64Url(`${row.bot_id}\n${row.item_uid}\n${row.cycle}`)).slice(0, 32)}` }
  const stub = env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(row.host_id))
  const queued = await stub.enqueue(`item:${row.item_uid}:${row.cycle}`, 'item_answer', {
    conversation,
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    kind: 'item_answer',
    botId: row.bot_id,
    itemUid: row.item_uid,
    cycle: row.cycle,
    askEventId: row.ask_event_id,
    revision: row.revision,
    interactionId: (action.action_ts ?? press.data.trigger_id ?? `${message.ts}:${user.id}`).slice(0, 128),
    originConversation,
    actor: { userId: user.id, role: owner ? 'owner' : 'member', ...(user.name ? { name: user.name.slice(0, 200) } : {}) },
    answer: { mode: 'structured', answers: [{ optionIndices: [index] }] }
  })
  try {
    const shown = card(row.item_number, row.title, JSON.parse(row.content) as ConnectorItemAskContent, `<@${user.id}> chose ${question.options[index]!.label}.`)
    await slackCall(env, team.id, 'chat.update', { channel: channel.id, ts: message.ts, ...shown })
  } catch (error) {
    if (!(error instanceof PostUnavailable)) throw error
  }
  return queued ? 1 : 0
}
