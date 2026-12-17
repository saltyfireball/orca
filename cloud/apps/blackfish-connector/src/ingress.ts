// Webhook ingress: verify the source's signature, read the event, and route it to every host of the
// account that owns the installation. A 2xx is answered only once every host took it, so the source
// retries a failed route (and ingress_seen keeps a retry of a routed one from routing twice).
import { listenersFor, routeConversations } from './conversations'
import { firstSighting, forgetSighting, hostsOf, installation, installationSecret, upsertInstallation, deleteInstallation } from './directory'
import { accountsIn } from './links'
import { eventsSeenBy } from './event-scope'
import type { Env } from './env'
import type { IngressEvent, IngressSource } from './events'
import { readText, json, refuse } from './http'
import { readGitHub } from './ingress/github'
import { linearOrganization, readLinear, type LinearSession } from './ingress/linear'
import { closeLinearSession, linearActivity, openLinearSession, PostUnavailable } from './posting'
import { readSlack } from './ingress/slack'
import { itemAskPress } from './item-asks'
import { freshTimestamp, verifyGitHub, verifyLinear, verifySlack } from './ingress/verify'

export const INGRESS_PATHS = {
  github: '/webhooks/github',
  linear: '/webhooks/linear',
  slack: '/webhooks/slack',
  slackInteractions: '/webhooks/slack/interactions'
} as const

// GitHub caps a webhook at 25 MB; the fields read here are near the top, but the signature is over all of it.
const MAX_WEBHOOK_BYTES = 25 * 1024 * 1024
// BAD-1918. Linear and Slack events and Slack's button presses are small; more is refused unread.
const MAX_SMALL_WEBHOOK_BYTES = 1024 * 1024
// A request whose signature header is missing or malformed is refused before its body is read.
const GITHUB_SIGNATURE = /^sha256=[0-9a-f]{64}$/i
const LINEAR_SIGNATURE = /^[0-9a-f]{64}$/i
const SLACK_SIGNATURE = /^v0=[0-9a-f]{64}$/i

/** Slack's signature header and a fresh timestamp, read before the body; the refusal, or null. */
function slackHeadersRefusal(request: Request): Response | null {
  if (!SLACK_SIGNATURE.test(request.headers.get('x-slack-signature') ?? '')) {
    return refuse(401, 'bad_signature')
  }
  return freshTimestamp(Number(request.headers.get('x-slack-request-timestamp')) * 1000) ? null : refuse(401, 'stale')
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * What routing one delivery did: deliveries queued, the hosts it reached (null: no account hears the
 * workspace), and its messages another delivery had already taken.
 */
type Routed = { queued: number; hosts: number | null; taken: number }

/**
 * Routes events of one installation to every account that may hear it (its owner, and accounts whose
 * person proved on a connect trip they belong there, BAD-1893, for what that person sees, BAD-1917),
 * each with its own person as the owner; then a person's messages to the bot conversations they start
 * or continue.
 */
async function route(env: Env, source: IngressSource, workspaceId: string, events: IngressEvent[], botUserId: string, appNames: readonly string[]): Promise<Routed> {
  const owner = await installation(env.DB, source, workspaceId)
  const accounts = await accountsIn(env.DB, source, workspaceId, owner)
  if (accounts.length === 0) {
    return { queued: 0, hosts: null, taken: 0 }
  }
  let queued = 0
  let hosts = 0
  for (const account of accounts) {
    // BAD-1917: the installation's owner hears all of it; anyone else only what their person sees.
    const heard = account.accountId === owner?.accountId ? events : await eventsSeenBy(env, source, workspaceId, account, events)
    if (heard.length === 0 && events.length > 0) continue
    for (const hostId of await hostsOf(env.DB, account.accountId)) {
      hosts++
      const stub = env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId))
      for (const event of heard) {
        queued += await stub.route({ ...event, ownerUserId: account.userId, botUserId })
      }
    }
  }
  let taken = 0
  if (events.length > 0) {
    const conversations = await routeConversations(env, events, await listenersFor(env.DB, source, accounts), appNames, botUserId)
    queued += conversations.queued
    taken = conversations.taken
  }
  return { queued, hosts, taken }
}

/**
 * Routes a delivery id once. One no account hears yet (its installation's owner has not signed in)
 * is not remembered (BAD-1926): nothing was done with it, so the source's retry, or an operator's
 * redelivery once someone hears the workspace, is routed then. GitHub redelivers under the same id.
 */
async function once(env: Env, source: IngressSource, deliveryId: string, work: () => Promise<Routed>): Promise<Response> {
  if (!(await firstSighting(env.DB, source, deliveryId))) {
    return json({ ok: true, duplicate: true })
  }
  try {
    const routed = await work()
    if (routed.hosts === null) {
      await forgetSighting(env.DB, source, deliveryId)
    }
    return json({ ok: true, queued: routed.queued, hosts: routed.hosts ?? 0 })
  } catch (error) {
    await forgetSighting(env.DB, source, deliveryId)
    throw error
  }
}

export async function githubWebhook(env: Env, request: Request): Promise<Response> {
  if (!env.GITHUB_WEBHOOK_SECRET) {
    return refuse(503, 'not_configured')
  }
  if (!GITHUB_SIGNATURE.test(request.headers.get('x-hub-signature-256') ?? '')) {
    return refuse(401, 'bad_signature')
  }
  const text = await readText(request, MAX_WEBHOOK_BYTES)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  if (!(await verifyGitHub(env.GITHUB_WEBHOOK_SECRET, text, request.headers.get('x-hub-signature-256')))) {
    return refuse(401, 'bad_signature')
  }
  const eventName = request.headers.get('x-github-event') ?? ''
  const deliveryId = request.headers.get('x-github-delivery') ?? ''
  if (!deliveryId) {
    return refuse(400, 'missing_delivery')
  }
  if (eventName === 'ping') {
    return json({ ok: true })
  }
  const payload = parse(text)
  const slug = env.GITHUB_APP_SLUG ? [env.GITHUB_APP_SLUG, `${env.GITHUB_APP_SLUG}[bot]`] : []
  // The installation's own handles (per account) are read once its owner is known.
  const first = readGitHub(eventName, deliveryId, payload, slug)
  if (first.installation?.kind === 'created') {
    await upsertInstallation(env.DB, {
      source: 'github',
      workspaceId: first.installation.installationId,
      workspaceName: first.installation.accountLogin,
      ownerUserId: first.installation.installerId
    })
    return json({ ok: true })
  }
  if (first.installation?.kind === 'deleted') {
    await deleteInstallation(env.DB, 'github', first.installation.installationId)
    return json({ ok: true })
  }
  const installationId = first.installationId
  if (!installationId) {
    return json({ ok: true, queued: 0 })
  }
  return once(env, 'github', deliveryId, async () => {
    const owner = await installation(env.DB, 'github', installationId)
    const names = [...slug, ...(owner?.mentionNames ?? [])]
    const { events } = names.length === slug.length ? first : readGitHub(eventName, deliveryId, payload, names)
    return await firstOfEach(env, 'github', events, (fresh) => route(env, 'github', installationId, fresh, env.GITHUB_APP_BOT_USER_ID ?? '', names))
  })
}

/**
 * BAD-1941. Drops the events whose `oncePer` key an earlier delivery already routed, then routes the
 * rest; a key is forgotten again when nothing heard it or the route failed, like the delivery's own id.
 */
async function firstOfEach(env: Env, source: IngressSource, events: IngressEvent[], work: (events: IngressEvent[]) => Promise<Routed>): Promise<Routed> {
  const keys = [...new Set(events.flatMap((event) => (event.oncePer ? [event.oncePer] : [])))]
  const claimed: string[] = []
  for (const key of keys) {
    if (await firstSighting(env.DB, source, key)) claimed.push(key)
  }
  const fresh = events.filter((event) => !event.oncePer || claimed.includes(event.oncePer))
  const forget = () => Promise.all(claimed.map((key) => forgetSighting(env.DB, source, key)))
  try {
    const routed = await work(fresh)
    if (routed.hosts === null) await forget()
    return routed
  } catch (error) {
    await forget()
    throw error
  }
}

export async function linearWebhook(env: Env, request: Request): Promise<Response> {
  if (!LINEAR_SIGNATURE.test(request.headers.get('linear-signature') ?? '')) {
    return refuse(401, 'bad_signature')
  }
  const text = await readText(request, MAX_SMALL_WEBHOOK_BYTES)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  const payload = parse(text)
  const organizationId = linearOrganization(payload)
  if (!organizationId) {
    return refuse(400, 'missing_organization')
  }
  // The organization's own webhook signs with its secret; the OAuth app's webhook (agent sessions)
  // with the app's one secret, whatever organization installed it.
  const secrets = [(await installationSecret(env.DB, 'linear', organizationId)) ?? env.LINEAR_WEBHOOK_SECRET, env.LINEAR_APP_WEBHOOK_SECRET].filter((secret): secret is string => Boolean(secret))
  if (secrets.length === 0) {
    return refuse(404, 'unknown_workspace')
  }
  const signature = request.headers.get('linear-signature')
  let verified = false
  for (const secret of secrets) {
    if (await verifyLinear(secret, text, signature)) {
      verified = true
      break
    }
  }
  if (!verified) {
    return refuse(401, 'bad_signature')
  }
  const deliveryId = request.headers.get('linear-delivery') ?? ''
  const owner = await installation(env.DB, 'linear', organizationId)
  const read = readLinear(deliveryId || 'none', payload, owner?.mentionNames ?? [])
  if (!freshTimestamp(read.timestampMs)) {
    return refuse(401, 'stale')
  }
  if (!deliveryId) {
    return refuse(400, 'missing_delivery')
  }
  const session = read.session
  if (!session) {
    return once(env, 'linear', deliveryId, () => route(env, 'linear', organizationId, read.events, '', owner?.mentionNames ?? []))
  }
  return once(env, 'linear', deliveryId, () => agentSession(env, organizationId, session, read.events, owner?.mentionNames ?? []))
}

// The acknowledging thought a mention of the app gets at once, before its bot has read it.
export const AGENT_SESSION_ACK = 'On it.'
export const AGENT_SESSION_NOBODY = 'No bot here takes requests from you yet.'
export const AGENT_SESSION_NOT_ISSUE = 'I can only answer on issues for now.'

/**
 * A Linear agent session event: the session is acknowledged at once with a thought (Linear marks
 * an agent unresponsive that sends nothing within about 10 seconds), and its message routed like a
 * comment mention. The bot's reply on the issue answers the session (postReply). One nobody takes,
 * and one not on an issue, is answered here so it does not wait forever.
 */
async function agentSession(env: Env, organizationId: string, session: LinearSession, events: IngressEvent[], mentionNames: readonly string[]): Promise<Routed> {
  const send = async (content: Parameters<typeof linearActivity>[3]) => {
    try {
      await linearActivity(env, organizationId, session.id, content)
    } catch (error) {
      if (!(error instanceof PostUnavailable)) throw error
      console.warn('[blackfish-connector] agent activity not sent', error.message)
    }
  }
  if (events.length === 0) {
    if (!session.issueId) await send({ type: 'response', body: AGENT_SESSION_NOT_ISSUE })
    return { queued: 0, hosts: 0, taken: 0 }
  }
  const issueId = session.issueId!
  await openLinearSession(env, organizationId, issueId, session.id)
  await send({ type: 'thought', body: AGENT_SESSION_ACK })
  const routed = await route(env, 'linear', organizationId, events, '', mentionNames)
  if (routed.queued === 0 && routed.taken === 0 && (await closeLinearSession(env, organizationId, issueId, session.id))) {
    await send({ type: 'response', body: AGENT_SESSION_NOBODY })
  }
  return routed
}

export async function slackWebhook(env: Env, request: Request): Promise<Response> {
  if (!env.SLACK_SIGNING_SECRET) {
    return refuse(503, 'not_configured')
  }
  const early = slackHeadersRefusal(request)
  if (early) return early
  const text = await readText(request, MAX_SMALL_WEBHOOK_BYTES)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  const timestamp = request.headers.get('x-slack-request-timestamp')
  if (!(await verifySlack(env.SLACK_SIGNING_SECRET, text, timestamp, request.headers.get('x-slack-signature')))) {
    return refuse(401, 'bad_signature')
  }
  const read = readSlack(parse(text))
  if (read.kind === 'challenge') {
    return json({ challenge: read.challenge })
  }
  if (!read.teamId || !read.eventId) {
    return json({ ok: true, queued: 0 })
  }
  const teamId = read.teamId
  // The app's own user in the team, so its own messages never start a rule.
  const botUserId = String((parse(text) as { authorizations?: { user_id?: string }[] } | null)?.authorizations?.[0]?.user_id ?? '')
  return once(env, 'slack', read.eventId, () => route(env, 'slack', teamId, read.events, botUserId, []))
}

/** BAD-1896. Slack interactivity: a form post (`payload=<json>`), signed as events are. */
export async function slackInteraction(env: Env, request: Request): Promise<Response> {
  if (!env.SLACK_SIGNING_SECRET) {
    return refuse(503, 'not_configured')
  }
  const early = slackHeadersRefusal(request)
  if (early) return early
  const text = await readText(request, MAX_SMALL_WEBHOOK_BYTES)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  const timestamp = request.headers.get('x-slack-request-timestamp')
  if (!(await verifySlack(env.SLACK_SIGNING_SECRET, text, timestamp, request.headers.get('x-slack-signature')))) {
    return refuse(401, 'bad_signature')
  }
  await itemAskPress(env, parse(new URLSearchParams(text).get('payload') ?? ''))
  // Slack wants an empty 200 within three seconds; the card is updated in place.
  return new Response(null, { status: 200 })
}
