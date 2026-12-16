// The connector contract's routes (cloud/packages/connector-contract/src/connector-endpoints.ts) for
// a signed-in host: hello, poll, acks and events carry its bots' event rules, their deliveries and
// its turn state; replies post a bot's answer where its conversation is (BAD-1893); the connect
// trips, links and default bots are the account's; the shares routes serve bot shares. BAD-1896:
// access requests, actions, item asks, webhooks, a bot's own posts and member lookups. A route not
// served here (Discord, a bot's own Slack app) answers 404, which the desktop reads as that feature
// being off.
import { CONNECTOR_PATHS } from '../../../packages/connector-contract/src/connector-endpoints'
import { CONNECTOR_LIMITS } from '../../../packages/connector-contract/src/connector-limits'
import { ConnectorHelloRequestSchema } from '../../../packages/connector-contract/src/hello-messages'
import { ConnectorAcksRequestSchema, ConnectorPollRequestSchema } from '../../../packages/connector-contract/src/delivery-messages'
import { ConnectorEventsRequestSchema, ConnectorReplyRequestSchema } from '../../../packages/connector-contract/src/event-messages'
import { WEBHOOK_ROUTE_ROOTS } from '../../../packages/connector-contract/src/webhook-routes'
import { accessRequests } from './access-requests'
import { actions, botPost } from './actions'
import { syncItemAsk } from './item-asks'
import { gitHubUsers, linearMembers } from './members'
import { takeTurnEvents } from './turns'
import { helloHooks, webhookRoutes } from './webhooks'
import { z } from 'zod'
import { authenticate, readBearer } from './auth'
import { saveHello } from './bots'
import { CONNECT_SOURCES, connectRedeem, connectStart } from './connect'
import { threadOf } from './conversations'
import { installation, installationsOf, type HostIdentity } from './directory'
import type { Env } from './env'
import { json, noContent, readJson, refuse } from './http'
import { accessOf, linksOf, setDefaultBot, unlink } from './links'
import { PostUnavailable, postReply } from './posting'
import { ensureSchema } from './schema'
import { hostShares, teammateShares } from './shares'

const DefaultBotBody = z.object({ v: z.literal(1), botId: z.string().min(1).max(CONNECTOR_LIMITS.maxBotIdLength).nullable(), userId: z.string().min(1).max(128).optional() })

function queue(env: Env, host: HostIdentity) {
  return env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(host.hostId))
}

function holdMs(env: Env, asked: number | undefined): number {
  const configured = Number(env.POLL_HOLD_MS ?? '25000')
  const cap = Math.min(Number.isFinite(configured) ? configured : 25_000, CONNECTOR_LIMITS.pollTimeoutMs - 10_000)
  return Math.max(0, Math.min(asked ?? cap, cap))
}

const decode = (part: string | undefined): string => {
  try {
    return decodeURIComponent(part ?? '')
  } catch {
    return ''
  }
}

export async function connector(env: Env, request: Request, path: string): Promise<Response> {
  const host = await authenticate(env, request)
  let read: Promise<{ ok: true; value: unknown } | { ok: false; status: number }> | null = null
  const raw = () => (read ??= readJson(request, CONNECTOR_LIMITS.maxRequestBytes))
  const bodyValue = async (): Promise<unknown> => {
    const result = await raw()
    return result.ok ? result.value : undefined
  }
  // A phone reaches its share's held messages with its share credential instead of a token.
  if (path.startsWith(`${CONNECTOR_PATHS.shares}/`)) {
    return teammateShares(env, host, host ? null : readBearer(request), request, path, bodyValue)
  }
  if (!host) {
    return refuse(401, 'invalid_token')
  }
  const method = request.method
  const url = new URL(request.url)
  const body = async <T extends z.ZodType>(schema: T): Promise<z.infer<T> | Response> => {
    const result = await raw()
    if (!result.ok) {
      return refuse(result.status, result.status === 413 ? 'request_too_large' : 'invalid_request')
    }
    const parsed = schema.safeParse(result.value)
    return parsed.success ? parsed.data : refuse(400, 'invalid_request')
  }
  if (path === CONNECTOR_PATHS.hello && method === 'PUT') {
    const hello = await body(ConnectorHelloRequestSchema)
    if (hello instanceof Response) return hello
    const answer = await queue(env, host).sayHello(hello)
    await saveHello(env.DB, host, hello)
    const webhookTombstones = env.TOKEN_KEY ? await helloHooks(env, host, hello) : []
    return json(webhookTombstones.length > 0 ? { ...answer, webhookTombstones } : answer)
  }
  if (path === CONNECTOR_PATHS.poll && method === 'POST') {
    const poll = await body(ConnectorPollRequestSchema)
    if (poll instanceof Response) return poll
    const answer = await queue(env, host).poll(poll.helloRev, holdMs(env, poll.holdMs))
    return json(answer.body, answer.status)
  }
  if (path === CONNECTOR_PATHS.acks && method === 'POST') {
    const acks = await body(ConnectorAcksRequestSchema)
    if (acks instanceof Response) return acks
    return (await queue(env, host).acks(acks.helloRev, acks.acks)) ? noContent() : refuse(409, 'hello_required')
  }
  // Turn events (BAD-1896, turns.ts): each conversation's turn state, and what its thread shows.
  // Answers come through replies, since this cloud does not list replies.outbox.
  if (path === CONNECTOR_PATHS.events && method === 'POST') {
    const events = await body(ConnectorEventsRequestSchema)
    if (events instanceof Response) return events
    return takeTurnEvents(env, host, events)
  }
  if (path === CONNECTOR_PATHS.replies && method === 'POST') {
    const reply = await body(ConnectorReplyRequestSchema)
    if (reply instanceof Response) return reply
    return replies(env, host, reply)
  }
  if (path === CONNECTOR_PATHS.accessRequests || path.startsWith(`${CONNECTOR_PATHS.accessRequests}/`)) {
    return accessRequests(env, host, method, path.slice(CONNECTOR_PATHS.accessRequests.length), body)
  }
  if (path === CONNECTOR_PATHS.actions && method === 'POST') {
    return actions(env, host, body)
  }
  if (path === CONNECTOR_PATHS.itemAsks && method === 'POST') {
    return syncItemAsk(env, host, body)
  }
  if (path.startsWith(WEBHOOK_ROUTE_ROOTS.hooks) || path.startsWith(`${WEBHOOK_ROUTE_ROOTS.calls}/`)) {
    return webhookRoutes(env, host, request, path, body)
  }
  const botPostRoute = new RegExp(`^${CONNECTOR_PATHS.bots}/([^/]+)/(posts|linear/comments)$`).exec(path)
  if (botPostRoute && method === 'POST') {
    return botPost(env, host, decode(botPostRoute[1]), botPostRoute[2] as 'posts' | 'linear/comments', body)
  }
  if (path === CONNECTOR_PATHS.links && method === 'GET') {
    return links(env, host)
  }
  if (path.startsWith(`${CONNECTOR_PATHS.links}/`) && method === 'DELETE') {
    const [source, workspaceId, userId] = path.slice(CONNECTOR_PATHS.links.length + 1).split('/').map(decode)
    if (!source || workspaceId === undefined || !userId) return refuse(404, 'not_found')
    return (await unlink(env.DB, host.accountId, { source, workspaceId, userId })) > 0 ? noContent() : refuse(404, 'not_linked')
  }
  for (const source of CONNECT_SOURCES) {
    const base = CONNECTOR_PATHS[source]
    if (path === `${base}/connect` && method === 'POST') {
      return connectStart(env, host, source, request, await bodyValue())
    }
    if (path === `${base}/connect/redeem` && method === 'POST') {
      return connectRedeem(env, host, source, await bodyValue())
    }
  }
  if (path === `${CONNECTOR_PATHS.github}/state` && method === 'GET') {
    return gitHubState(env, host)
  }
  if (path === `${CONNECTOR_PATHS.github}/link` && method === 'DELETE') {
    const userId = url.searchParams.get('userId') ?? undefined
    await unlink(env.DB, host.accountId, { source: 'github', ...(userId ? { userId } : {}) })
    return noContent()
  }
  if (path === `${CONNECTOR_PATHS.github}/users` && method === 'GET') {
    return gitHubUsers(env, host, url.searchParams.get('q') ?? '')
  }
  if (path === `${CONNECTOR_PATHS.github}/default-bot` && method === 'PUT') {
    const chosen = await body(DefaultBotBody)
    if (chosen instanceof Response) return chosen
    const set = await setDefaultBot(env.DB, host.accountId, { source: 'github', ...(chosen.userId ? { userId: chosen.userId } : {}) }, chosen.botId)
    return set ? noContent() : refuse(404, 'not_linked')
  }
  if (path === `${CONNECTOR_PATHS.linear}/state` && method === 'GET') {
    return linearState(env, host)
  }
  const linearWorkspace = new RegExp(`^${CONNECTOR_PATHS.linear}/workspaces/([^/]+)(/default-bot|/members)?$`).exec(path)
  if (linearWorkspace) {
    const workspaceId = decode(linearWorkspace[1])
    if (linearWorkspace[2] === '/members' && method === 'GET') {
      return linearMembers(env, host, workspaceId, url.searchParams.get('q') ?? '')
    }
    if (!linearWorkspace[2] && method === 'DELETE') {
      await unlink(env.DB, host.accountId, { source: 'linear', workspaceId })
      return noContent()
    }
    if (linearWorkspace[2] === '/default-bot' && method === 'PUT') {
      const chosen = await body(DefaultBotBody)
      if (chosen instanceof Response) return chosen
      return (await setDefaultBot(env.DB, host.accountId, { source: 'linear', workspaceId }, chosen.botId)) ? noContent() : refuse(404, 'not_linked')
    }
  }
  const botShare = new RegExp(`^${CONNECTOR_PATHS.bots}/([^/]+)/shares/(.+)$`).exec(path)
  if (botShare) {
    return hostShares(env, host, request, decode(botShare[1]), botShare[2]!.split('/').map(decode), bodyValue)
  }
  return refuse(404, 'not_found')
}

/** POST replies: the bot's answer, posted once per replyId, only by the host whose thread it is. */
async function replies(env: Env, host: HostIdentity, reply: z.infer<typeof ConnectorReplyRequestSchema>): Promise<Response> {
  const thread = await threadOf(env.DB, reply.conversation.source, reply.conversation.externalId)
  if (!thread || thread.hostId !== host.hostId) {
    return refuse(409, 'not_this_hosts_thread')
  }
  await ensureSchema(env.DB)
  const done = await env.DB.prepare('SELECT message_id FROM replies WHERE host_id = ? AND reply_id = ?').bind(host.hostId, reply.replyId).first<{ message_id: string }>()
  if (done) {
    return json({ status: 'posted', messageId: done.message_id })
  }
  // Inline review notes follow the text where they are not posted as a review.
  const notes = reply.review?.comments.map((note) => `- \`${note.path}:${note.line}\` ${note.body}`).join('\n')
  const text = notes ? `${reply.text}\n\n${notes}` : reply.text
  try {
    const messageId = await postReply(env, thread.target, text)
    await env.DB.prepare('INSERT INTO replies (host_id, reply_id, message_id, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(host.hostId, reply.replyId, messageId, Date.now()).run()
    return json({ status: 'posted', messageId })
  } catch (error) {
    if (error instanceof PostUnavailable) {
      console.warn('[blackfish-connector] reply not posted', thread.source, error.message)
      return refuse(503, 'source_unavailable')
    }
    throw error
  }
}

async function links(env: Env, host: HostIdentity): Promise<Response> {
  const linked = await linksOf(env.DB, host.accountId)
  const out = linked.map((row) => ({ source: row.source, workspaceId: row.workspaceId, workspaceName: row.workspaceName, userId: row.userId, name: row.name, linkedAt: row.linkedAt }))
  // An operator-linked workspace's owner shows too, unless a trip linked the same person.
  for (const row of await installationsOf(env.DB, host.accountId)) {
    if (row.ownerUserId && row.source !== 'github' && !out.some((entry) => entry.source === row.source && entry.workspaceId === row.workspaceId && entry.userId === row.ownerUserId)) {
      out.push({ source: row.source, workspaceId: row.workspaceId, workspaceName: row.workspaceName, userId: row.ownerUserId, name: '', linkedAt: row.createdAt })
    }
  }
  return json({ links: out })
}

const GITHUB_LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/

async function gitHubState(env: Env, host: HostIdentity): Promise<Response> {
  const owned = await installationsOf(env.DB, host.accountId)
  const reached = await accessOf(env.DB, host.accountId, 'github')
  const names = new Map(owned.filter((row) => row.source === 'github').map((row) => [row.workspaceId, row.workspaceName]))
  for (const row of reached) {
    if (!names.has(row.workspaceId)) {
      const known = await env.DB.prepare(`SELECT workspace_name FROM installations WHERE source = 'github' AND workspace_id = ?`).bind(row.workspaceId).first<{ workspace_name: string }>()
      names.set(row.workspaceId, known?.workspace_name ?? '')
    }
  }
  const linked = await linksOf(env.DB, host.accountId, 'github')
  const accounts = linked.map((row) => ({
    userId: row.userId,
    login: row.name,
    installations: reached.filter((access) => access.userId === row.userId).map((access) => access.workspaceId),
    defaultBotId: row.defaultBotId
  }))
  const slug = env.GITHUB_APP_SLUG ?? 'blackfish'
  return json({
    installUrl: `https://github.com/apps/${encodeURIComponent(slug)}/installations/new`,
    account: accounts[0] ? { userId: accounts[0].userId, login: accounts[0].login } : null,
    accounts,
    installations: [...names]
      .filter(([, login]) => GITHUB_LOGIN.test(login))
      .map(([installationId, accountLogin]) => ({ installationId, accountLogin, repositories: null })),
    defaultBotId: accounts[0]?.defaultBotId ?? null
  })
}

async function linearState(env: Env, host: HostIdentity): Promise<Response> {
  const workspaces = []
  for (const row of await linksOf(env.DB, host.accountId, 'linear')) {
    workspaces.push({
      workspaceId: row.workspaceId,
      name: row.workspaceName,
      urlKey: row.urlKey,
      installed: (await installation(env.DB, 'linear', row.workspaceId)) !== null,
      userId: row.userId,
      userName: row.name,
      defaultBotId: row.defaultBotId
    })
  }
  // An organization the operator linked to the account, with no trip yet.
  for (const row of await installationsOf(env.DB, host.accountId)) {
    if (row.source === 'linear' && row.ownerUserId && !workspaces.some((entry) => entry.workspaceId === row.workspaceId)) {
      workspaces.push({ workspaceId: row.workspaceId, name: row.workspaceName, urlKey: '', installed: true, userId: row.ownerUserId, userName: '', defaultBotId: null })
    }
  }
  return json({ installUrl: 'https://linear.app/settings/api', workspaces })
}
