// BAD-1893. Bot conversations a person starts in a source: a message that mentions the app (and,
// after it, a bot's handle) starts the bot's conversation on its host, bound to the thread, issue
// or pull request; later messages there from people who may ask the bot continue it. A turn's
// answer comes back on its turn end (turns.ts, BAD-1934) and a host's own posts through
// /v1/connector/replies (connector.ts), each posted where the thread is.
import { z } from 'zod'
import { CONNECTOR_LIMITS } from '../../../packages/connector-contract/src/connector-limits'
import { BARE_MENTION_TEXT } from '../../../packages/connector-contract/src/delivery-messages'
import type { ConnectorBot } from '../../../packages/connector-contract/src/hello-messages'
import { botsOf, hostedBot, type HostedBot } from './bots'
import { sourceUrl, type Env } from './env'
import type { IngressEvent, PostTarget, SourceMessage } from './events'
import { firstSighting, forgetSighting } from './directory'
import { GITHUB_LINK_WORKSPACE, linksOf } from './links'
import { ensureSchema } from './schema'
import { recordAccessRequest } from './access-requests'
import { call, PostUnavailable, postReply, postToken } from './posting'

export type Thread = { source: string; conversationId: string; accountId: string; hostId: string; botId: string; target: PostTarget }

/** An account that may hear the workspace, and its own people there (the bots' owner). */
export type Listener = { accountId: string; userIds: string[] }

export async function threadOf(db: D1Database, source: string, conversationId: string): Promise<Thread | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT * FROM threads WHERE source = ? AND conversation_id = ?')
    .bind(source, conversationId)
    .first<{ source: string; conversation_id: string; account_id: string; host_id: string; bot_id: string; target: string }>()
  return row
    ? { source: row.source, conversationId: row.conversation_id, accountId: row.account_id, hostId: row.host_id, botId: row.bot_id, target: JSON.parse(row.target) as PostTarget }
    : null
}

/** Binds the thread to one bot, unless another bound it first; the thread as it now stands. */
async function bind(db: D1Database, thread: Thread): Promise<Thread | null> {
  await db
    .prepare('INSERT INTO threads (source, conversation_id, account_id, host_id, bot_id, target, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(thread.source, thread.conversationId, thread.accountId, thread.hostId, thread.botId, JSON.stringify(thread.target), Date.now())
    .run()
  return threadOf(db, thread.source, thread.conversationId)
}

/** The account's own people in a source: every GitHub user it linked, else its person in the workspace. */
export async function listenersFor(db: D1Database, source: string, accounts: { accountId: string; userId: string }[]): Promise<Listener[]> {
  const out: Listener[] = []
  for (const account of accounts) {
    const ids = new Set<string>(account.userId ? [account.userId] : [])
    if (source === 'github') {
      for (const row of await linksOf(db, account.accountId, 'github')) {
        ids.add(row.userId)
      }
    }
    out.push({ accountId: account.accountId, userIds: [...ids] })
  }
  return out
}

/** owner or member when this person may ask the bot in this workspace, else null. */
function roleOf(bot: ConnectorBot, listener: Listener, event: IngressEvent): 'owner' | 'member' | null {
  const actorId = event.quote.actorId
  if (listener.userIds.includes(actorId)) {
    return 'owner'
  }
  const rows = (bot.sharedAppWorkspaces ?? []).filter((row) => row.source === event.source && row.workspaceId === event.workspaceId)
  if (rows.some((row) => row.members.includes(actorId))) {
    return 'member'
  }
  // Slack's people from an older machine come as the bot's own list.
  return event.source === 'slack' && rows.length === 0 && bot.members.includes(actorId) ? 'member' : null
}

/** Whether the bot is turned on in this workspace (its hello lists it there). */
function servesHere(bot: ConnectorBot, event: IngressEvent): boolean {
  if (bot.paused) {
    return false
  }
  const rows = bot.sharedAppWorkspaces ?? []
  return rows.some((row) => row.source === event.source && row.workspaceId === event.workspaceId) ||
    (event.source === 'slack' && !rows.some((row) => row.source === 'slack') && bot.members.length > 0)
}

const WORD = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * The text without the first mention token found, the word that follows it (a bot's handle), and
 * the token's own name (a bot may have the app's mention name as its handle).
 */
function afterMention(text: string, tokens: readonly string[]): { rest: string; handle: string | null; named: string | null } {
  const lower = text.toLowerCase()
  for (const token of tokens) {
    const wanted = token.toLowerCase()
    const at = lower.indexOf(wanted)
    if (at === -1) continue
    const before = text.slice(0, at).trim()
    const after = text.slice(at + wanted.length).replace(/^[\s,:]+/, '')
    const word = /^(\S+)/.exec(after)?.[1]?.replace(/[,:]$/, '').toLowerCase() ?? ''
    const name = wanted.replace(/^@/, '')
    return { rest: [before, after].filter(Boolean).join(' ').trim(), handle: WORD.test(word) ? word : null, named: WORD.test(name) ? name : null }
  }
  return { rest: text.trim(), handle: null, named: null }
}

/** How a mention of the app is written: @name, and in Slack <@its user id>. */
function mentionTokens(event: IngressEvent, names: readonly string[], botUserId: string): string[] {
  const tokens = names.map((name) => `@${name.replace(/^@/, '')}`)
  // Longest first, so @app[bot] is never read as @app followed by text.
  const all = event.source === 'slack' && botUserId ? [`<@${botUserId}>`, ...tokens] : tokens
  return all.sort((a, b) => b.length - a.length)
}

function stripHandle(rest: string, handle: string): string {
  return rest.replace(new RegExp(`^${handle}[\\s,:]*`, 'i'), '').trim()
}

type Pick = { hosted: HostedBot; role: 'owner' | 'member'; prompt: string }

// The fork's default quick-task router (FORK_QUICK_TASK_DEFAULT_ROUTER, "Dispatcher"): it hands a
// task to the bot that owns it, so a mention that names no bot goes to it.
export const ROUTER_HANDLE = 'dispatcher'

/** The bots turned on where the event is, and those the asker may ask there. */
type Candidates = { serving: HostedBot[]; askable: Pick[] }

/**
 * The bot a mention asks: by the handle after the mention, the asker's default, the router bot, the
 * bot whose handle is the app's own mention name, or the only one the asker may ask.
 */
async function pickBot(env: Env, event: IngressEvent, message: SourceMessage, listeners: Listener[], names: string[]): Promise<Candidates & { pick: Pick | null }> {
  const listenerOf = new Map(listeners.map((listener) => [listener.accountId, listener]))
  const { rest, handle, named: appNamed } = afterMention(message.text, names)
  const serving = (await botsOf(env.DB, listeners.map((listener) => listener.accountId))).filter((hosted) => servesHere(hosted.bot, event))
  const askable: Pick[] = []
  for (const hosted of serving) {
    const role = roleOf(hosted.bot, listenerOf.get(hosted.accountId)!, event)
    if (role) askable.push({ hosted, role, prompt: rest })
  }
  const found = (pick: Pick | null | undefined) => ({ serving, askable, pick: pick ?? null })
  if (askable.length === 0) {
    return found(null)
  }
  const byHandle = handle ? askable.find((pick) => pick.hosted.bot.handle === handle) : undefined
  if (byHandle && handle) {
    return found({ ...byHandle, prompt: stripHandle(rest, handle) })
  }
  // The asker's own default, where they are a linked person of an account.
  for (const listener of listeners) {
    if (!listener.userIds.includes(event.quote.actorId)) continue
    const links = await linksOf(env.DB, listener.accountId, event.source)
    const workspaceId = event.source === 'github' ? GITHUB_LINK_WORKSPACE : event.workspaceId
    const chosen = links.find((row) => row.userId === event.quote.actorId && row.workspaceId === workspaceId)?.defaultBotId
    const byDefault = chosen ? askable.find((pick) => pick.hosted.accountId === listener.accountId && pick.hosted.bot.id === chosen) : undefined
    if (byDefault) return found(byDefault)
  }
  // "@app words": the router takes it, else the bot named like the app (the next word is words).
  const byRole = askable.find((pick) => pick.hosted.bot.handle === ROUTER_HANDLE) ?? (appNamed ? askable.find((pick) => pick.hosted.bot.handle === appNamed) : undefined)
  return found(byRole ?? (askable.length === 1 ? askable[0] : null))
}

function placeIdOf(botId: string): string {
  const raw = new TextEncoder().encode(JSON.stringify(['bot', botId]))
  let text = ''
  for (const byte of raw) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function asker(event: IngressEvent, message: SourceMessage, role: 'owner' | 'member', text: string) {
  return {
    userId: event.quote.actorId,
    ...(event.quote.actor ? { name: event.quote.actor } : {}),
    role,
    place: message.place,
    text,
    context: [],
    ...(event.quote.url ? { url: event.quote.url } : {})
  }
}

/** What routing a delivery's messages did: requests queued, and messages another delivery took first. */
export type ConversationsRouted = { queued: number; taken: number }

/**
 * Starts or continues bot conversations for one source delivery's events. A message is taken once
 * however many of its events, or of the source's webhooks, carry it: a Linear comment that mentions
 * the app comes as a Comment and as the agent session it opens, under one message key.
 */
export async function routeConversations(
  env: Env,
  events: readonly IngressEvent[],
  listeners: Listener[],
  appNames: readonly string[],
  botUserId: string
): Promise<ConversationsRouted> {
  const seen = new Set<string>()
  let queued = 0
  let taken = 0
  // A mention's event first, so a message that is also a plain comment counts as the mention.
  const ordered = [...events].sort((a, b) => Number(b.message?.mentioned ?? false) - Number(a.message?.mentioned ?? false))
  for (const event of ordered) {
    const message = event.message
    if (!message || seen.has(message.key) || (botUserId && event.quote.actorId === botUserId)) continue
    seen.add(message.key)
    const one = await routeOne(env, event, message, listeners, mentionTokens(event, appNames, botUserId))
    if (one === 'taken') taken++
    else queued += one
  }
  return { queued, taken }
}

/**
 * Claims a message for the one delivery that acts on it; false when another took it first. `act`
 * runs only for the claim, which is let go again when it fails, so the source's retry acts.
 */
async function claimed(env: Env, event: IngressEvent, message: SourceMessage, act: () => Promise<number>): Promise<number | 'taken'> {
  // A message key is unique in its workspace only (a Slack channel and ts).
  const claim = `${message.target.source}:message`
  const key = `${event.workspaceId}:${message.key}`
  if (!(await firstSighting(env.DB, claim, key))) {
    return 'taken'
  }
  try {
    return await act()
  } catch (error) {
    await forgetSighting(env.DB, claim, key)
    throw error
  }
}

async function routeOne(env: Env, event: IngressEvent, message: SourceMessage, listeners: Listener[], names: string[]): Promise<number | 'taken'> {
  const askedAt = Date.now()
  const conversation = { source: event.source, externalId: event.conversationId }
  const expiresAt = askedAt + CONNECTOR_LIMITS.requestWaitMs
  const bound = await threadOf(env.DB, event.source, event.conversationId)
  if (bound) {
    const listener = listeners.find((entry) => entry.accountId === bound.accountId)
    const hosted = listener ? await hostedBot(env.DB, bound.hostId, bound.botId) : null
    const role = hosted && listener ? roleOf(hosted.bot, listener, event) : null
    if (!hosted || !role) {
      return 0
    }
    const { rest, handle } = message.mentioned ? afterMention(message.text, names) : { rest: message.text.trim(), handle: null }
    const words = handle && handle === hosted.bot.handle ? stripHandle(rest, handle) : rest
    const bare = words === ''
    const text = bare ? BARE_MENTION_TEXT : words
    return claimed(env, event, message, () => queue(env, bound.hostId, message, {
      conversation,
      expiresAt,
      kind: 'send',
      text,
      asker: asker(event, message, role, text),
      ...(bare ? { bareMention: true } : {}),
      ...(message.mentioned ? { mentioned: true } : {}),
      askedAt
    }))
  }
  if (!message.mentioned) {
    return 0
  }
  return claimed(env, event, message, () => startOne(env, event, message, listeners, names, conversation, expiresAt, askedAt))
}

async function startOne(
  env: Env,
  event: IngressEvent,
  message: SourceMessage,
  listeners: Listener[],
  names: string[],
  conversation: { source: string; externalId: string },
  expiresAt: number,
  askedAt: number
): Promise<number> {
  const { pick, serving, askable } = await pickBot(env, event, message, listeners, names)
  if (!pick) {
    await notTaken(env, event, message, listeners, names, serving, askable)
    return 0
  }
  const thread = await bind(env.DB, {
    source: event.source,
    conversationId: event.conversationId,
    accountId: pick.hosted.accountId,
    hostId: pick.hosted.hostId,
    botId: pick.hosted.bot.id,
    target: message.target
  })
  if (!thread || thread.hostId !== pick.hosted.hostId || thread.botId !== pick.hosted.bot.id) {
    return 0
  }
  const bare = pick.prompt === ''
  const prompt = bare ? BARE_MENTION_TEXT : pick.prompt
  return queue(env, pick.hosted.hostId, message, {
    conversation,
    expiresAt,
    kind: 'start',
    agent: pick.hosted.bot.agent,
    placeId: placeIdOf(pick.hosted.bot.id),
    prompt,
    asker: asker(event, message, pick.role, prompt),
    mentioned: true,
    ...(bare ? { bareMention: true } : {}),
    askedAt
  })
}

/**
 * A mention no bot was picked for is answered in its thread, never dropped: someone who may ask
 * several bots is told the handles to write; someone a bot does not take gets a Request access ask
 * (BAD-1896) or, when no one bot is meant, a short note.
 */
async function notTaken(env: Env, event: IngressEvent, message: SourceMessage, listeners: Listener[], names: string[], serving: HostedBot[], askable: Pick[]): Promise<void> {
  if (askable.length > 1) {
    const handles = [...new Set(askable.flatMap((pick) => (pick.hosted.bot.handle ? [pick.hosted.bot.handle] : [])))].sort()
    // Never the app's own mention: the note must not read as a mention when it comes back.
    await postNote(env, message.target, `Which bot? Mention me with a bot's handle first, like "${handles[0] ?? 'handle'} <what to do>". Bots here: ${handles.join(', ')}.`)
    return
  }
  // GitHub hears no one the owner did not add (a public repository's strangers are not answered).
  if (event.source !== 'slack' && event.source !== 'linear') {
    return
  }
  if (serving.length === 0) {
    await postNote(env, message.target, 'No bot is turned on here yet.')
    return
  }
  if (!(await askForAccess(env, event, message, listeners, names, serving))) {
    await postNote(env, message.target, 'No bot here takes requests from you yet.')
  }
}

async function postNote(env: Env, target: PostTarget, text: string): Promise<void> {
  try {
    await postReply(env, target, text)
  } catch (error) {
    if (!(error instanceof PostUnavailable)) throw error
    console.warn('[blackfish-connector] note not posted', target.source, error.message)
  }
}

/**
 * BAD-1896. A mention in Slack or Linear of a bot that does not take its writer (named by its
 * handle, or the only bot turned on there): records a Request access ask for the bot's owner and
 * says so in the thread, once while it waits. False when no one bot is meant, so the caller
 * answers instead.
 */
async function askForAccess(env: Env, event: IngressEvent, message: SourceMessage, listeners: Listener[], names: string[], serving: HostedBot[]): Promise<boolean> {
  const { handle, named: appNamed } = afterMention(message.text, names)
  const listenerOf = new Map(listeners.map((listener) => [listener.accountId, listener]))
  const byHandle = (wanted: string | null) => (wanted ? serving.filter((hosted) => hosted.bot.handle === wanted) : [])
  const named = [byHandle(handle), byHandle(ROUTER_HANDLE), byHandle(appNamed)].find((list) => list.length > 0) ?? []
  const asked = named.length === 1 ? named[0]! : serving.length === 1 ? serving[0]! : null
  if (!asked || roleOf(asked.bot, listenerOf.get(asked.accountId)!, event)) {
    return false
  }
  const requester = {
    id: event.quote.actorId,
    name: event.quote.actor ?? '',
    handle: '',
    detail: event.actorDetail ?? '',
    ...(event.source === 'slack' ? await slackPerson(env, event.workspaceId, event.quote.actorId) : {})
  }
  const recorded = await recordAccessRequest(env.DB, { accountId: asked.accountId, botId: asked.bot.id, event, requester })
  if (!recorded) {
    // Asked already and still waiting: said once in the thread.
    return true
  }
  // The link opens the request in its owner's Orca only (the redeem refuses any other account).
  await postNote(env, message.target, `${asked.bot.name} doesn't take requests from you yet. I've asked its owner to add you. Owner: orca://bot/access-request?t=${recorded.token}`)
  return true
}

/** Slack's username, real name and picture of a person, read with the team's posting token; empty when not available. */
async function slackPerson(env: Env, teamId: string, userId: string): Promise<{ name?: string; handle?: string; detail?: string; avatarUrl?: string }> {
  try {
    const token = await postToken(env, 'slack', teamId)
    const info = await call(
      `${sourceUrl(env, 'slackApi')}/api/users.info?user=${encodeURIComponent(userId)}`,
      { headers: { authorization: `Bearer ${token}` } },
      z.object({ ok: z.literal(true), user: z.object({ name: z.string().optional(), real_name: z.string().optional(), profile: z.object({ display_name: z.string().optional(), image_192: z.string().optional() }).optional() }) })
    )
    const user = info.user
    const name = user.profile?.display_name || user.real_name || user.name
    return {
      ...(name ? { name: name.slice(0, 200) } : {}),
      ...(user.name ? { handle: user.name.slice(0, 200) } : {}),
      ...(user.real_name ? { detail: user.real_name.slice(0, 200) } : {}),
      ...(user.profile?.image_192?.startsWith('https://') ? { avatarUrl: user.profile.image_192 } : {})
    }
  } catch (error) {
    if (error instanceof PostUnavailable) return {}
    throw error
  }
}

async function queue(env: Env, hostId: string, message: SourceMessage, delivery: Record<string, unknown> & { conversation: { source: string; externalId: string } }): Promise<number> {
  // A Slack message's pickup and finished reactions go on the newest one asked (turns.ts).
  if (message.target.source === 'slack') {
    const ts = message.key.slice(message.key.indexOf(':') + 1)
    await env.DB.prepare('INSERT INTO thread_asks (source, conversation_id, message_id, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET message_id = excluded.message_id, at = excluded.at')
      .bind('slack', delivery.conversation.externalId, ts, Date.now())
      .run()
  }
  const stub = env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId))
  return (await stub.enqueue(`${message.target.source}:${message.key}`, 'request', delivery)) ? 1 : 0
}
