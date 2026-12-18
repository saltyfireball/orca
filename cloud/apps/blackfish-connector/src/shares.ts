// BAD-1893. Bot shares (share-messages.ts): a host lists who each bot is shared with in its hello
// (bots.ts keeps the rows); a teammate's Orca lists the bots shared with its account, accepts or
// declines one, and holds a message for a host that is away. The host answers an accept with a
// sealed offer, and registers a teammate's phone's credential by hash. The cloud sees who, which
// bot and when, never a message's words (they are sealed to the host's key).
import { CONNECTOR_LIMITS } from '../../../packages/connector-contract/src/connector-limits'
import {
  ConnectorShareAcceptRequestSchema,
  ConnectorShareDeclineRequestSchema,
  ConnectorShareDeviceRequestSchema,
  ConnectorShareHoldRequestSchema,
  ConnectorShareOfferRequestSchema,
  ShareIdSchema
} from '../../../packages/connector-contract/src/share-messages'
import { hostedBot, hostHello } from './bots'
import { sha256Base64Url } from './crypto'
import type { HostIdentity } from './directory'
import type { Env } from './env'
import { json, noContent, refuse } from './http'
import { SHARE_SEND } from './host-queue'
import { ensureSchema } from './schema'

type ShareRow = { share_id: string; host_id: string; owner_account_id: string; bot_id: string; account_id: string | null; email: string | null; declined: number; resolved_sent: number }

const SHARES_FEATURE = 'bots.shares'

function queueOf(env: Env, hostId: string) {
  return env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId))
}

const shareConversation = (shareId: string) => ({ source: 'orca' as const, externalId: shareId })

/** The caller's share by id (its account, or the email the share was sent to once resolved). */
async function sharedWithCaller(env: Env, caller: HostIdentity, shareId: string): Promise<ShareRow | null> {
  await ensureSchema(env.DB)
  return env.DB.prepare('SELECT * FROM shares WHERE share_id = ? AND account_id = ? AND declined = 0').bind(shareId, caller.accountId).first<ShareRow>()
}

/** The caller's open invites: to their verified email, or (BAD-1987) to their GitHub login. */
async function invitesOfCaller(env: Env, caller: HostIdentity): Promise<(ShareRow & { by_login: number })[]> {
  const byEmail = caller.email
    ? (await env.DB.prepare('SELECT *, 0 AS by_login FROM shares WHERE email = ? AND account_id IS NULL AND declined = 0').bind(caller.email).all<ShareRow & { by_login: number }>()).results
    : []
  const byLogin = caller.githubLogin
    ? (
        await env.DB.prepare(
          `SELECT shares.*, 1 AS by_login FROM shares JOIN share_logins USING (host_id, bot_id, share_id)
           WHERE share_logins.github_login = ? AND shares.account_id IS NULL AND shares.declined = 0`
        )
          .bind(caller.githubLogin)
          .all<ShareRow & { by_login: number }>()
      ).results
    : []
  return [...byEmail, ...byLogin]
}

/** Invites to the caller's verified email or GitHub login become the caller's, and each host hears so once. */
async function resolveInvites(env: Env, caller: HostIdentity): Promise<void> {
  // A login with no verified email answers with its GitHub no-reply address, as the login service names it.
  const email = caller.email ?? (caller.githubLogin && caller.githubId ? `${caller.githubId}+${caller.githubLogin}@users.noreply.github.com` : null)
  if (!email) {
    return
  }
  for (const row of await invitesOfCaller(env, caller)) {
    await env.DB.prepare('UPDATE shares SET account_id = ? WHERE host_id = ? AND bot_id = ? AND share_id = ? AND account_id IS NULL')
      .bind(caller.accountId, row.host_id, row.bot_id, row.share_id)
      .run()
    const queued = await queueOf(env, row.host_id).enqueue(`resolved:${row.share_id}`, 'share_resolved', {
      conversation: shareConversation(row.share_id),
      expiresAt: Date.now() + CONNECTOR_LIMITS.requestWaitMs,
      kind: 'share_resolved',
      shareId: row.share_id,
      botId: row.bot_id,
      email,
      accountId: caller.accountId,
      ...(row.by_login ? { githubLogin: caller.githubLogin } : {})
    })
    if (queued) {
      await env.DB.prepare('UPDATE shares SET resolved_sent = 1 WHERE host_id = ? AND bot_id = ? AND share_id = ?').bind(row.host_id, row.bot_id, row.share_id).run()
    }
  }
}

async function heldStates(env: Env, hostId: string, shareId: string, accountId: string | null) {
  const since = Date.now() - CONNECTOR_LIMITS.requestWaitMs
  const { results } = await (accountId
    ? env.DB.prepare('SELECT client_message_id, state, at FROM share_held WHERE host_id = ? AND share_id = ? AND account_id = ? AND at > ? ORDER BY at DESC LIMIT ?').bind(hostId, shareId, accountId, since, CONNECTOR_LIMITS.maxShareHeldStates)
    : env.DB.prepare('SELECT client_message_id, state, at FROM share_held WHERE host_id = ? AND share_id = ? AND at > ? ORDER BY at DESC LIMIT ?').bind(hostId, shareId, since, CONNECTOR_LIMITS.maxShareHeldStates)
  ).all<{ client_message_id: string; state: string; at: number }>()
  return results.map((row) => ({ clientMessageId: row.client_message_id, state: row.state }))
}

/** GET `${shares}/mine`. */
async function mine(env: Env, caller: HostIdentity): Promise<Response> {
  await ensureSchema(env.DB)
  await resolveInvites(env, caller)
  const { results } = await env.DB.prepare('SELECT * FROM shares WHERE account_id = ? AND declined = 0 ORDER BY share_id').bind(caller.accountId).all<ShareRow>()
  const shares = []
  for (const row of results) {
    const hosted = await hostedBot(env.DB, row.host_id, row.bot_id)
    const hello = await hostHello(env.DB, row.host_id)
    if (!hosted || !hello || !hello.features.includes(SHARES_FEATURE)) continue
    const { results: offers } = await env.DB.prepare('SELECT device_key, sealed_offer FROM share_offers WHERE host_id = ? AND share_id = ? ORDER BY at')
      .bind(row.host_id, row.share_id)
      .all<{ device_key: string; sealed_offer: string }>()
    shares.push({
      shareId: row.share_id,
      botId: row.bot_id,
      botName: hosted.bot.name,
      ownerName: hello.ownerName || hello.hostName,
      hostOnline: await queueOf(env, row.host_id).online(),
      state: offers.length > 0 ? 'ready' : 'needs-accept',
      ...(hosted.bot.botPurpose ? { botPurpose: hosted.bot.botPurpose } : {}),
      ...(hosted.bot.agentCard ? { agentCard: hosted.bot.agentCard } : {}),
      ...(hello.hostKey ? { hostKey: hello.hostKey } : {}),
      ...(offers.length > 0 ? { offers: offers.map((offer) => ({ devicePublicKey: offer.device_key, sealedOffer: offer.sealed_offer })) } : {}),
      held: await heldStates(env, row.host_id, row.share_id, caller.accountId)
    })
  }
  return json({ v: 1, shares })
}

/** The phone credential's share, by the hash its host registered. */
async function shareOfCredential(env: Env, credential: string): Promise<{ hostId: string; shareId: string } | null> {
  await ensureSchema(env.DB)
  const row = await env.DB.prepare('SELECT host_id, share_id FROM share_devices WHERE credential_hash = ?')
    .bind(await sha256Base64Url(credential))
    .first<{ host_id: string; share_id: string }>()
  return row ? { hostId: row.host_id, shareId: row.share_id } : null
}

/**
 * The teammate's routes under `/v1/shares`. `caller` is the connector-token caller, or null for a
 * phone's share credential (`bearer`), which reaches only the messages routes of its own share.
 */
export async function teammateShares(env: Env, caller: HostIdentity | null, bearer: string | null, request: Request, path: string, body: () => Promise<unknown>): Promise<Response> {
  const parts = path.split('/').filter(Boolean).slice(2)
  if (caller && request.method === 'GET' && parts.length === 1 && parts[0] === 'mine') {
    return mine(env, caller)
  }
  const shareId = parts[0] ?? ''
  if (!ShareIdSchema.safeParse(shareId).success || parts.length !== 2) {
    return refuse(404, 'not_found')
  }
  const action = parts[1]
  let share: ShareRow | null = null
  if (caller) {
    share = await sharedWithCaller(env, caller, shareId)
  } else if (bearer && action === 'messages') {
    const owned = await shareOfCredential(env, bearer)
    share = owned && owned.shareId === shareId
      ? await env.DB.prepare('SELECT * FROM shares WHERE host_id = ? AND share_id = ? AND declined = 0').bind(owned.hostId, shareId).first<ShareRow>()
      : null
  } else {
    return refuse(401, 'invalid_token')
  }
  if (!share || !share.account_id) {
    return refuse(404, 'unknown_share')
  }
  const hello = await hostHello(env.DB, share.host_id)
  if (!hello || !hello.features.includes(SHARES_FEATURE)) {
    return refuse(409, 'host_not_sharing')
  }
  const queue = queueOf(env, share.host_id)
  const base = { conversation: shareConversation(shareId), expiresAt: Date.now() + CONNECTOR_LIMITS.requestWaitMs, shareId, botId: share.bot_id, accountId: share.account_id }
  if (caller && action === 'accept' && request.method === 'POST') {
    const accept = ConnectorShareAcceptRequestSchema.safeParse(await body())
    if (!accept.success) return refuse(400, 'invalid_request')
    const { v: _v, ...ask } = accept.data
    // Each accept is queued: a repeat (an expired relay invite) has the host mint a fresh offer.
    await queue.enqueue(`accept:${shareId}:${crypto.randomUUID()}`, 'share_accept', { ...base, kind: 'share_accept', ...ask })
    return json({ status: 'queued' }, 202)
  }
  if (caller && action === 'decline' && request.method === 'POST') {
    if (!ConnectorShareDeclineRequestSchema.safeParse(await body()).success) return refuse(400, 'invalid_request')
    await env.DB.prepare('UPDATE shares SET declined = 1 WHERE host_id = ? AND bot_id = ? AND share_id = ?').bind(share.host_id, share.bot_id, shareId).run()
    await queue.enqueue(`declined:${shareId}`, 'share_declined', { ...base, kind: 'share_declined' })
    return json({ status: 'declined' })
  }
  if (action === 'messages' && request.method === 'POST') {
    const hold = ConnectorShareHoldRequestSchema.safeParse(await body())
    if (!hold.success) return refuse(400, 'invalid_request')
    if (!hello.hostKey) {
      return refuse(409, 'host_not_sharing')
    }
    const deliveryId = crypto.randomUUID()
    const held = await env.DB.prepare(
      `INSERT INTO share_held (host_id, share_id, client_message_id, account_id, delivery_id, state, at) VALUES (?, ?, ?, ?, ?, 'waiting', ?) ON CONFLICT DO NOTHING`
    )
      .bind(share.host_id, shareId, hold.data.clientMessageId, share.account_id, deliveryId, Date.now())
      .run()
    if ((held.meta.changes ?? 0) === 0) {
      return json({ status: 'duplicate' })
    }
    await queue.enqueue(`held:${shareId}:${hold.data.clientMessageId}`, SHARE_SEND, { ...base, kind: 'share_send', clientMessageId: hold.data.clientMessageId, sealed: hold.data.sealed }, deliveryId)
    return json({ status: 'held' })
  }
  if (action === 'messages' && request.method === 'GET') {
    return json({ v: 1, held: await heldStates(env, share.host_id, shareId, caller ? share.account_id : null) })
  }
  return refuse(404, 'not_found')
}

/** The host's routes under `${bots}/<bot id>/shares/<share id>/...`: an offer, a phone's credential. */
export async function hostShares(env: Env, host: HostIdentity, request: Request, botId: string, rest: string[], body: () => Promise<unknown>): Promise<Response> {
  const [shareId, what, deviceId] = rest
  if (!shareId || !ShareIdSchema.safeParse(shareId).success) {
    return refuse(404, 'not_found')
  }
  await ensureSchema(env.DB)
  const share = await env.DB.prepare('SELECT * FROM shares WHERE host_id = ? AND bot_id = ? AND share_id = ?').bind(host.hostId, botId, shareId).first<ShareRow>()
  if (!share) {
    return refuse(404, 'unknown_share')
  }
  if (what === 'offer' && rest.length === 2 && request.method === 'PUT') {
    const offer = ConnectorShareOfferRequestSchema.safeParse(await body())
    if (!offer.success) return refuse(400, 'invalid_request')
    await env.DB.prepare(
      'INSERT INTO share_offers (host_id, share_id, device_key, sealed_offer, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET sealed_offer = excluded.sealed_offer, at = excluded.at'
    )
      .bind(host.hostId, shareId, offer.data.devicePublicKey, offer.data.sealedOffer, Date.now())
      .run()
    return noContent()
  }
  if (what === 'devices' && deviceId && rest.length === 3 && /^[A-Za-z0-9_-]{1,128}$/.test(deviceId)) {
    if (request.method === 'DELETE') {
      await env.DB.prepare('DELETE FROM share_devices WHERE host_id = ? AND share_id = ? AND device_id = ?').bind(host.hostId, shareId, deviceId).run()
      return noContent()
    }
    if (request.method === 'PUT') {
      const device = ConnectorShareDeviceRequestSchema.safeParse(await body())
      if (!device.success) return refuse(400, 'invalid_request')
      await env.DB.batch([
        env.DB.prepare('DELETE FROM share_devices WHERE credential_hash = ? AND NOT (host_id = ? AND share_id = ? AND device_id = ?)').bind(device.data.credentialHash, host.hostId, shareId, deviceId),
        env.DB.prepare(
          'INSERT INTO share_devices (host_id, share_id, device_id, credential_hash) VALUES (?, ?, ?, ?) ON CONFLICT (host_id, share_id, device_id) DO UPDATE SET credential_hash = excluded.credential_hash'
        ).bind(host.hostId, shareId, deviceId, device.data.credentialHash)
      ])
      return noContent()
    }
  }
  return refuse(404, 'not_found')
}
