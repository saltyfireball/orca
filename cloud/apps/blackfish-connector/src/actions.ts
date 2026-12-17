// BAD-1896. The shared verbs a bot takes in a source (POST /v1/connector/actions, action-messages.ts),
// and a bot's own posts outside a conversation (POST bots/<id>/posts in a Slack channel, POST
// bots/<id>/linear/comments on a Linear issue). The bot must be one the calling host listed, and the
// place must be in a workspace whose installation the host's account owns, or inside a thread bound
// to the host. A post is made once per postId.
import { z } from 'zod'
import {
  CONNECTOR_ACTION_VERBS,
  ConnectorActionRequestSchema,
  formatConnectorRef,
  parseConnectorRef,
  workspaceRef,
  type ConnectorRef
} from '../../../packages/connector-contract/src/action-messages'
import { ConnectorBotLinearCommentRequestSchema } from '../../../packages/connector-contract/src/linear-messages'
import { ConnectorBotPostRequestSchema } from '../../../packages/connector-contract/src/slack-bot-messages'
import { hostedBot, type HostedBot } from './bots'
import { installationsOf, type HostIdentity } from './directory'
import type { Env } from './env'
import { json, refuse } from './http'
import { threadOf } from './conversations'
import { find } from './find'
import { PostUnavailable } from './posting'
import { ensureSchema } from './schema'
import { ActionRefused, deleteAt, editAt, postAt, reactAt, readAt, type Posted } from './source-api'

// The verbs served here; any other is answered as unsupported, so the bot hears why.
const SERVED = ['reply', 'read', 'post', 'react', 'edit', 'delete'] as const
const SOURCES = ['github', 'linear', 'slack'] as const

type Body = <T extends z.ZodType>(schema: T) => Promise<z.infer<T> | Response>

const refused = (refusal: string, message: string) => json({ ok: false, refusal, message })

/** The sources the bot is turned on in, from its host's hello. */
function botSources(bot: HostedBot['bot']): (typeof SOURCES)[number][] {
  const rows = bot.sharedAppWorkspaces ?? []
  return SOURCES.filter((source) => rows.some((row) => row.source === source) || (source === 'slack' && bot.members.length > 0))
}

async function once(env: Env, host: HostIdentity, botId: string, postId: string | undefined, post: () => Promise<Posted>): Promise<Posted> {
  if (!postId) {
    return post()
  }
  await ensureSchema(env.DB)
  const done = await env.DB.prepare('SELECT result FROM bot_posts WHERE host_id = ? AND bot_id = ? AND post_id = ?').bind(host.hostId, botId, postId).first<{ result: string }>()
  if (done) {
    return JSON.parse(done.result) as Posted
  }
  const posted = await post()
  await env.DB.prepare('INSERT INTO bot_posts (host_id, bot_id, post_id, result, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(host.hostId, botId, postId, JSON.stringify(posted), Date.now())
    .run()
  return posted
}

export async function actions(env: Env, host: HostIdentity, body: Body): Promise<Response> {
  const request = await body(ConnectorActionRequestSchema)
  if (request instanceof Response) return request
  const hosted = await hostedBot(env.DB, host.hostId, request.botId)
  if (!hosted) {
    return refused('unknown_bot', 'This machine lists no bot by that id; say hello again first.')
  }
  if (request.verb === 'capabilities') {
    return json({ ok: true, result: { sources: capabilities(hosted.bot) } })
  }
  if (request.verb === 'places') {
    const workspaces = (hosted.bot.sharedAppWorkspaces ?? [])
      .filter((row) => (SOURCES as readonly string[]).includes(row.source))
      .map((row) => ({ source: row.source, ref: formatConnectorRef(workspaceRef(row.source, row.workspaceId)), label: row.workspaceId }))
    return json({ ok: true, result: { workspaces } })
  }
  // BAD-1938: GitHub repositories only (find.ts); anything else is refused in words saying so.
  if (request.verb === 'find') {
    try {
      const found = await find(env, host, request.ref, request.args.of)
      return found.ok ? json({ ok: true, result: { matches: found.matches } }) : refused(found.refusal, found.message)
    } catch (error) {
      if (error instanceof PostUnavailable) return refused('source_unavailable', `GitHub could not be reached just now (${error.message}); try again shortly.`)
      throw error
    }
  }
  if (!(SERVED as readonly string[]).includes(request.verb) || request.verb === 'reply') {
    return refused('unsupported', `This cloud does not take ${request.verb} yet.`)
  }
  const at = request.ref ? parseConnectorRef(request.ref) : null
  if (!at) {
    return refused('bad_ref', 'Name the place or message by its ref (source:workspace:container[:thread][:message]).')
  }
  if (!(await mayActAt(env, host, at))) {
    return refused('not_reachable', `This account has no ${at.source} workspace ${at.workspaceId}, or this bot has no conversation there.`)
  }
  const args = request.args
  try {
    switch (request.verb) {
      case 'post': {
        if (!args.text) return refused('bad_args', 'post takes text.')
        const posted = await once(env, host, hosted.bot.id, args.postId, () => postAt(env, at, args.text!))
        return json({ ok: true, result: posted })
      }
      case 'read': {
        const messages = await readAt(env, at, args.limit ?? 20)
        return json({ ok: true, result: { target: { ref: formatConnectorRef(at), label: at.containerId }, messages } })
      }
      case 'react':
        if (!args.emoji) return refused('bad_args', 'react takes an emoji.')
        await reactAt(env, at, args.emoji, args.remove === true)
        return json({ ok: true, result: { target: { ref: formatConnectorRef(at), label: 'message' } } })
      case 'edit':
        if (!args.text) return refused('bad_args', 'edit takes text.')
        await editAt(env, at, args.text)
        return json({ ok: true, result: { target: { ref: formatConnectorRef(at), label: 'message' } } })
      case 'delete':
        await deleteAt(env, at)
        return json({ ok: true, result: { target: { ref: formatConnectorRef(at), label: 'message' } } })
    }
  } catch (error) {
    if (error instanceof ActionRefused) return refused(error.refusal, error.message)
    if (error instanceof PostUnavailable) return refused('source_unavailable', `The source could not be reached just now (${error.message}); try again shortly.`)
    throw error
  }
  return refused('unsupported', `This cloud does not take ${request.verb} yet.`)
}

/** The conversation a ref is inside, as ingress names it (conversations.ts), or null for a whole place. */
function conversationOf(at: ConnectorRef): string | null {
  if (at.source === 'linear') return `${at.workspaceId}:${at.containerId}`
  return at.threadId ? `${at.workspaceId}:${at.containerId}:${at.threadId}` : null
}

/**
 * Where a bot may act: anywhere in a workspace its account owns (it linked the installation), and
 * elsewhere only inside a thread bound to this host. A person who proved on a connect trip that they
 * belong to a workspace has proved nothing about its other channels or repositories.
 */
async function mayActAt(env: Env, host: HostIdentity, at: ConnectorRef): Promise<boolean> {
  if ((await installationsOf(env.DB, host.accountId)).some((row) => row.source === at.source && row.workspaceId === at.workspaceId)) {
    return true
  }
  const conversation = conversationOf(at)
  const thread = conversation ? await threadOf(env.DB, at.source, conversation) : null
  return thread?.hostId === host.hostId
}

function capabilities(bot: HostedBot['bot']) {
  return botSources(bot).map((source) => ({
    source,
    verbs: Object.fromEntries(
      CONNECTOR_ACTION_VERBS.map((verb) => {
        const served = (SERVED as readonly string[]).includes(verb)
        const githubTakeBack = source === 'github' && verb === 'react'
        if (source === 'github' && verb === 'find') {
          return [verb, { status: 'partial', actor: 'bot', reason: 'Finds repositories only: owner/name, a repository or run link, or a ref.' }]
        }
        return [verb, served ? { status: githubTakeBack ? 'partial' : 'yes', actor: 'bot', ...(githubTakeBack ? { reason: 'GitHub takes eight reactions, and none is taken back.' } : {}) } : { status: 'no', actor: 'bot', reason: 'Not served by this cloud yet.' }]
      })
    )
  }))
}

/** The workspaces of a source whose installation the account owns: where its bots post on their own. */
async function ownedWorkspaces(env: Env, host: HostIdentity, source: string): Promise<string[]> {
  return (await installationsOf(env.DB, host.accountId)).filter((row) => row.source === source).map((row) => row.workspaceId)
}

async function slackTeamOf(env: Env, host: HostIdentity, hosted: HostedBot, asked: string | undefined): Promise<string | null> {
  const owned = await ownedWorkspaces(env, host, 'slack')
  if (asked) {
    return owned.includes(asked) ? asked : null
  }
  const row = (hosted.bot.sharedAppWorkspaces ?? []).find((entry) => entry.source === 'slack' && owned.includes(entry.workspaceId))
  return row?.workspaceId ?? owned[0] ?? null
}

async function linearOrgsOf(env: Env, host: HostIdentity, hosted: HostedBot): Promise<string[]> {
  const owned = await ownedWorkspaces(env, host, 'linear')
  // The bot's own workspaces first, then the account's others.
  const rows = (hosted.bot.sharedAppWorkspaces ?? []).filter((row) => row.source === 'linear' && owned.includes(row.workspaceId)).map((row) => row.workspaceId)
  return [...new Set([...rows, ...owned])]
}

/** POST bots/<id>/posts and bots/<id>/linear/comments. */
export async function botPost(env: Env, host: HostIdentity, botId: string, kind: 'posts' | 'linear/comments', body: Body): Promise<Response> {
  const hosted = await hostedBot(env.DB, host.hostId, botId)
  if (!hosted) {
    return refuse(404, 'unknown_bot')
  }
  try {
    if (kind === 'posts') {
      const parsed = await body(ConnectorBotPostRequestSchema)
      if (parsed instanceof Response) return parsed
      const teamId = await slackTeamOf(env, host, hosted, parsed.teamId)
      if (!teamId) return refuse(409, 'not_installed')
      const at: ConnectorRef = { source: 'slack', workspaceId: teamId, containerId: parsed.channelId }
      await once(env, host, botId, parsed.postId, () => postAt(env, at, parsed.text))
      return json({})
    }
    const parsed = await body(ConnectorBotLinearCommentRequestSchema)
    if (parsed instanceof Response) return parsed
    const orgs = await linearOrgsOf(env, host, hosted)
    if (orgs.length === 0) return refuse(409, 'not_installed')
    // Linear takes an issue's key where it takes its id; the first organization that knows the key posts.
    let last: unknown = null
    for (const organizationId of orgs) {
      try {
        await once(env, host, botId, parsed.postId, () => postAt(env, { source: 'linear', workspaceId: organizationId, containerId: parsed.issue }, parsed.text))
        return json({})
      } catch (error) {
        if (!(error instanceof ActionRefused) && !(error instanceof PostUnavailable)) throw error
        last = error
      }
    }
    throw last
  } catch (error) {
    if (error instanceof ActionRefused) return refuse(404, error.refusal, error.message)
    if (error instanceof PostUnavailable) return refuse(503, 'source_unavailable')
    throw error
  }
}
