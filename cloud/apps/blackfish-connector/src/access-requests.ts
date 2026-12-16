// BAD-1896. Request access (access-request-messages.ts): someone a bot does not take mentioned it in
// Slack or Linear. The cloud records who asked, as the source's signed event names them, for the
// bot's account only; the owner's own Orca lists it, opens it from its link, and grants (adding the
// person to the bot's Who can ask on its host) or declines it. Nothing here changes who may ask: only
// the host's next hello does.
import { z } from 'zod'
import { ACCESS_REQUEST_TOKEN_PATTERN, ConnectorAccessRequestDecisionSchema, ConnectorAccessRequestRedeemSchema } from '../../../packages/connector-contract/src/access-request-messages'
import { botsOf } from './bots'
import { randomCode, sha256Base64Url } from './crypto'
import type { HostIdentity } from './directory'
import type { Env } from './env'
import type { IngressEvent } from './events'
import { json, noContent, refuse } from './http'
import { ensureSchema } from './schema'

// How long a request waits for its owner, and how long a grant is listed until its bot lists the person.
export const ACCESS_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000
const GRANTED_LISTED_MS = 7 * 24 * 60 * 60 * 1000

type Requester = { id: string; name: string; handle: string; detail: string; avatarUrl?: string }

type Row = {
  request_id: string
  account_id: string
  bot_id: string
  source: 'slack' | 'linear'
  workspace_id: string
  workspace_name: string
  requester: string
  state: string
  token_spent: number
  created_at: number
  expires_at: number
}

function view(row: Row) {
  return {
    requestId: row.request_id,
    botId: row.bot_id,
    source: row.source,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    requester: JSON.parse(row.requester) as Requester,
    createdAt: row.created_at,
    expiresAt: row.expires_at
  }
}

/**
 * Records a request for one bot of one account, once while it waits; the link token for its owner,
 * or null when that person already has one waiting for the bot there.
 */
export async function recordAccessRequest(
  db: D1Database,
  request: { accountId: string; botId: string; event: IngressEvent; requester: Requester; workspaceName?: string },
  now = Date.now()
): Promise<{ requestId: string; token: string } | null> {
  const { event } = request
  if (event.source !== 'slack' && event.source !== 'linear') {
    return null
  }
  await ensureSchema(db)
  // A request that expired unanswered is closed, so the person may ask again.
  await db.prepare(`UPDATE access_requests SET state = 'expired' WHERE state = 'pending' AND expires_at < ?`).bind(now).run()
  const token = randomCode()
  const requestId = `ar_${randomCode().slice(0, 24)}`
  const inserted = await db
    .prepare(
      `INSERT INTO access_requests (request_id, token_hash, account_id, bot_id, source, workspace_id, workspace_name, requester_id, requester, state, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT DO NOTHING`
    )
    .bind(
      requestId,
      await sha256Base64Url(token),
      request.accountId,
      request.botId,
      event.source,
      event.workspaceId,
      request.workspaceName ?? '',
      request.requester.id,
      JSON.stringify(request.requester),
      now,
      now + ACCESS_REQUEST_TTL_MS
    )
    .run()
  return (inserted.meta.changes ?? 0) > 0 ? { requestId, token } : null
}

/** Whether the account's bot lists the person for that source and workspace now (its hosts' last hellos). */
async function botListsPerson(db: D1Database, accountId: string, row: Row): Promise<boolean> {
  const requester = JSON.parse(row.requester) as Requester
  for (const hosted of await botsOf(db, [accountId])) {
    if (hosted.bot.id !== row.bot_id) continue
    const rows = (hosted.bot.sharedAppWorkspaces ?? []).filter((entry) => entry.source === row.source && entry.workspaceId === row.workspace_id)
    if (rows.some((entry) => entry.members.includes(requester.id))) return true
    if (row.source === 'slack' && rows.length === 0 && hosted.bot.members.includes(requester.id)) return true
  }
  return false
}

const RedeemBody = ConnectorAccessRequestRedeemSchema
const DecisionBody = ConnectorAccessRequestDecisionSchema

/** GET, `…/redeem` and `…/<id>/decision` for the calling host's account. */
export async function accessRequests(
  env: Env,
  host: HostIdentity,
  method: string,
  rest: string,
  body: <T extends z.ZodType>(schema: T) => Promise<z.infer<T> | Response>
): Promise<Response> {
  await ensureSchema(env.DB)
  const now = Date.now()
  if (rest === '' && method === 'GET') {
    const { results: waiting } = await env.DB
      .prepare(`SELECT * FROM access_requests WHERE account_id = ? AND state = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 100`)
      .bind(host.accountId, now)
      .all<Row>()
    const { results: grants } = await env.DB
      .prepare(`SELECT * FROM access_requests WHERE account_id = ? AND state = 'granted' AND decided_at > ? ORDER BY decided_at DESC LIMIT 100`)
      .bind(host.accountId, now - GRANTED_LISTED_MS)
      .all<Row>()
    const granted = []
    for (const row of grants) {
      if (!(await botListsPerson(env.DB, host.accountId, row))) granted.push(view(row))
    }
    return json({ requests: waiting.map(view), granted })
  }
  if (rest === '/redeem' && method === 'POST') {
    const redeem = await body(RedeemBody)
    if (redeem instanceof Response) return redeem
    if (!ACCESS_REQUEST_TOKEN_PATTERN.test(redeem.token)) return refuse(400, 'invalid_request')
    const row = await env.DB.prepare('SELECT * FROM access_requests WHERE token_hash = ?').bind(await sha256Base64Url(redeem.token)).first<Row>()
    if (!row || row.token_spent === 1 || row.state !== 'pending' || row.expires_at <= now) {
      return refuse(410, 'expired')
    }
    if (row.account_id !== host.accountId) {
      return refuse(403, 'not_owner')
    }
    // A token for a bot this machine does not have is left for the machine that has it.
    if (redeem.botIds && !redeem.botIds.includes(row.bot_id)) {
      return refuse(404, 'not_here')
    }
    const spent = await env.DB.prepare('UPDATE access_requests SET token_spent = 1 WHERE request_id = ? AND token_spent = 0').bind(row.request_id).run()
    return (spent.meta.changes ?? 0) > 0 ? json(view(row)) : refuse(410, 'expired')
  }
  const decision = /^\/([^/]+)\/decision$/.exec(rest)
  if (decision && method === 'POST') {
    const decided = await body(DecisionBody)
    if (decided instanceof Response) return decided
    let requestId = ''
    try {
      requestId = decodeURIComponent(decision[1]!)
    } catch {
      return refuse(404, 'expired')
    }
    // Decided once: a grant that loses to a decline elsewhere changes nothing.
    const changed = await env.DB
      .prepare(`UPDATE access_requests SET state = ?, decided_at = ? WHERE request_id = ? AND account_id = ? AND state = 'pending' AND expires_at > ?`)
      .bind(decided.decision, now, requestId, host.accountId, now)
      .run()
    return (changed.meta.changes ?? 0) > 0 ? noContent() : refuse(404, 'expired')
  }
  return refuse(404, 'not_found')
}
