// Webhook ingress: verify the source's signature, read the event, and route it to every host of the
// account that owns the installation. A 2xx is answered only once every host took it, so the source
// retries a failed route (and ingress_seen keeps a retry of a routed one from routing twice).
import { listenersFor, routeConversations } from './conversations'
import { firstSighting, forgetSighting, hostsOf, installation, installationSecret, upsertInstallation, deleteInstallation } from './directory'
import { accountsIn } from './links'
import type { Env } from './env'
import type { IngressEvent, IngressSource } from './events'
import { readText, json, refuse } from './http'
import { readGitHub } from './ingress/github'
import { linearOrganization, readLinear } from './ingress/linear'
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

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** What routing one delivery did: deliveries queued, and the hosts it reached (null: no account hears the workspace). */
type Routed = { queued: number; hosts: number | null }

/**
 * Routes events of one installation to every account that may hear it (its owner, and accounts whose
 * person proved on a connect trip they belong there, BAD-1893), each with its own person as the
 * owner; then a person's messages to the bot conversations they start or continue.
 */
async function route(env: Env, source: IngressSource, workspaceId: string, events: IngressEvent[], botUserId: string, appNames: readonly string[]): Promise<Routed> {
  const owner = await installation(env.DB, source, workspaceId)
  const accounts = await accountsIn(env.DB, source, workspaceId, owner)
  if (accounts.length === 0) {
    return { queued: 0, hosts: null }
  }
  let queued = 0
  let hosts = 0
  for (const account of accounts) {
    for (const hostId of await hostsOf(env.DB, account.accountId)) {
      hosts++
      const stub = env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId))
      for (const event of events) {
        queued += await stub.route({ ...event, ownerUserId: account.userId, botUserId })
      }
    }
  }
  if (events.length > 0) {
    queued += await routeConversations(env, events, await listenersFor(env.DB, source, accounts), appNames, botUserId)
  }
  return { queued, hosts }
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
    return route(env, 'github', installationId, events, env.GITHUB_APP_BOT_USER_ID ?? '', names)
  })
}

export async function linearWebhook(env: Env, request: Request): Promise<Response> {
  const text = await readText(request, MAX_WEBHOOK_BYTES)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  const payload = parse(text)
  const organizationId = linearOrganization(payload)
  if (!organizationId) {
    return refuse(400, 'missing_organization')
  }
  const secret = (await installationSecret(env.DB, 'linear', organizationId)) ?? env.LINEAR_WEBHOOK_SECRET
  if (!secret) {
    return refuse(404, 'unknown_workspace')
  }
  if (!(await verifyLinear(secret, text, request.headers.get('linear-signature')))) {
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
  return once(env, 'linear', deliveryId, () => route(env, 'linear', organizationId, read.events, '', owner?.mentionNames ?? []))
}

export async function slackWebhook(env: Env, request: Request): Promise<Response> {
  if (!env.SLACK_SIGNING_SECRET) {
    return refuse(503, 'not_configured')
  }
  const text = await readText(request, MAX_WEBHOOK_BYTES)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  const timestamp = request.headers.get('x-slack-request-timestamp')
  if (!freshTimestamp(Number(timestamp) * 1000)) {
    return refuse(401, 'stale')
  }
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
  const text = await readText(request, 1024 * 1024)
  if (text === null) {
    return refuse(413, 'request_too_large')
  }
  const timestamp = request.headers.get('x-slack-request-timestamp')
  if (!freshTimestamp(Number(timestamp) * 1000)) {
    return refuse(401, 'stale')
  }
  if (!(await verifySlack(env.SLACK_SIGNING_SECRET, text, timestamp, request.headers.get('x-slack-signature')))) {
    return refuse(401, 'bad_signature')
  }
  await itemAskPress(env, parse(new URLSearchParams(text).get('payload') ?? ''))
  // Slack wants an empty 200 within three seconds; the card is updated in place.
  return new Response(null, { status: 200 })
}
