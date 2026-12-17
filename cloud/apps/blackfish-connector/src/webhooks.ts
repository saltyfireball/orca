// BAD-1896. Cloud-hosted webhooks (webhook-routes.ts, webhook-messages.ts): a host mints a hook for
// one of its bots' automations and gets a URL and a key; anyone with the key POSTs a call to
// https://connector.<domain>/hooks/<hookId>/<key> (or with the key as a Bearer token). The cloud
// checks the key (and the sender's signature, when an adapter is set), keeps the call scrubbed of
// the key and of credential headers, and queues a trigger delivery for the hook's rule on its host
// when the rule's filters match. The host fetches the call (envelope) and asks to start its run
// (start), once per call, under the run caps. Keys are kept as their hash and sealed with TOKEN_KEY,
// so without TOKEN_KEY no hook is made and the hello does not list `webhooks`.
import { z } from 'zod'
import { helloShowsHookRuleGone, type ConnectorHelloRequest } from '../../../packages/connector-contract/src/hello-messages'
import { WEBHOOK_ENVELOPE_LIMITS, type WebhookEnvelope } from '../../../packages/connector-contract/src/webhook-envelope'
import {
  redactWebhookKeys,
  WEBHOOK_HOOK_ID_PATTERN,
  WEBHOOK_KEY_PATTERN,
  WEBHOOK_KEY_PREFIX,
  WEBHOOK_PATH_PREFIX,
  WEBHOOK_RUN_CAPS,
  webhookRuleId,
  type WebhookAdapterId
} from '../../../packages/connector-contract/src/webhook-names'
import {
  WebhookCallStartRequestSchema,
  WebhookMintRequestSchema,
  WebhookRevealRequestSchema,
  WebhookRotateRequestSchema,
  WebhookSampleRequestSchema,
  WebhookSecretRequestSchema,
  WebhookStateRequestSchema,
  WEBHOOK_ROUTE_ROOTS
} from '../../../packages/connector-contract/src/webhook-routes'
import { readBearer } from './auth'
import { boxOpen, boxSeal, sha256Base64Url, toBase64Url } from './crypto'
import type { HostIdentity } from './directory'
import type { Env } from './env'
import { json, noContent, readText, refuse } from './http'
import { hookLimitAnswer } from './rate-limit'
import { ensureSchema } from './schema'
import { generateSecret, keptHeader, verifyAdapter } from './webhook-adapters'

// How long a rotated-out key keeps working, unless the rotation stops it now.
const PREVIOUS_KEY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
// What a stored call keeps of its body; filters run on all of it first.
const STORED_BODY_CHARS = 256 * 1024
const MAX_CALL_ROWS = 50
const PENDING = `('queued', 'delivered')`
// BAD-1918. A hook's calls and refusal counts are kept this long (a host keeps an unreceived delivery
// as long), and at most KEPT_CALLS settled calls per hook; WEBHOOK_KEEP_MS shortens it for tests.
const KEEP_MS = 7 * 24 * HOUR_MS
const KEPT_CALLS = 100

function keepMs(env: Env): number {
  const set = Number(env.WEBHOOK_KEEP_MS)
  return Number.isFinite(set) && set > 0 ? set : KEEP_MS
}

/**
 * Drops one hook's calls past their keep, the refusal counts of minutes that ended before it, and its
 * settled calls past KEPT_CALLS.
 */
async function pruneHook(env: Env, hookId: string): Promise<void> {
  const before = Date.now() - keepMs(env)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM hook_calls WHERE hook_id = ? AND received_at < ?').bind(hookId, before),
    env.DB
      .prepare(
        `DELETE FROM hook_calls WHERE hook_id = ? AND state NOT IN ${PENDING} AND call_id NOT IN
           (SELECT call_id FROM hook_calls WHERE hook_id = ? AND state NOT IN ${PENDING} ORDER BY received_at DESC LIMIT ?)`
      )
      .bind(hookId, hookId, KEPT_CALLS),
    env.DB.prepare('DELETE FROM hook_refusals WHERE hook_id = ? AND minute <= ?').bind(hookId, before - 60_000)
  ])
}

/** BAD-1918. The hourly sweep: every hook's calls and refusal counts past their keep, idle hooks too. */
export async function pruneWebhookCalls(env: Env): Promise<void> {
  await ensureSchema(env.DB)
  const before = Date.now() - keepMs(env)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM hook_calls WHERE received_at < ?').bind(before),
    env.DB.prepare('DELETE FROM hook_refusals WHERE minute <= ?').bind(before - 60_000)
  ])
}

type Hook = {
  hook_id: string
  account_id: string
  host_id: string
  bot_id: string
  automation_id: string
  state: 'pending' | 'live' | 'paused' | 'orphaned'
  epoch: number
  key_hash: string
  key_sealed: string
  key_generation: number
  previous_key_hash: string | null
  previous_key_expires_at: number | null
  adapter: WebhookAdapterId | null
  secret_sealed: string | null
  created_at: number
}

type Body = <T extends z.ZodType>(schema: T) => Promise<z.infer<T> | Response>

function randomAlnum(length: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  // 62 letters: a byte above 247 would skew; drawing again for those keeps it uniform.
  let out = ''
  for (const byte of bytes) {
    if (byte < 248) out += alphabet[byte % 62]
  }
  return out.length === length ? out : out + randomAlnum(length - out.length)
}

function newKey(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return `${WEBHOOK_KEY_PREFIX}${toBase64Url(bytes)}`
}

async function hookOf(db: D1Database, hookId: string): Promise<Hook | null> {
  await ensureSchema(db)
  return db.prepare('SELECT * FROM hooks WHERE hook_id = ?').bind(hookId).first<Hook>()
}

async function view(db: D1Database, hook: Hook, origin: string) {
  const last = await db
    .prepare('SELECT received_at, state, signature_valid FROM hook_calls WHERE hook_id = ? ORDER BY received_at DESC LIMIT 1')
    .bind(hook.hook_id)
    .first<{ received_at: number; state: string; signature_valid: number }>()
  const pending = await db.prepare(`SELECT COUNT(*) AS n FROM hook_calls WHERE hook_id = ? AND state IN ${PENDING}`).bind(hook.hook_id).first<{ n: number }>()
  const previous = hook.previous_key_expires_at && hook.previous_key_expires_at > Date.now() ? hook.previous_key_expires_at : null
  return {
    hookId: hook.hook_id,
    automationId: hook.automation_id,
    botId: hook.bot_id,
    state: hook.state,
    epoch: hook.epoch,
    hostGen: 1,
    keyGeneration: hook.key_generation,
    url: `${origin}${WEBHOOK_PATH_PREFIX}${hook.hook_id}`,
    adapter: hook.adapter,
    previousKeyExpiresAt: previous,
    lastCall: last ? { at: last.received_at, state: last.state, signatureValid: last.signature_valid === 1 } : null,
    pendingCalls: pending?.n ?? 0
  }
}

/** An operation answered before, by its id; else runs it and keeps its answer. */
async function operation(db: D1Database, host: HostIdentity, operationId: string, run: () => Promise<{ status: number; body: unknown }>): Promise<Response> {
  await ensureSchema(db)
  const done = await db.prepare('SELECT answer FROM hook_operations WHERE host_id = ? AND operation_id = ?').bind(host.hostId, operationId).first<{ answer: string }>()
  if (done) {
    const kept = JSON.parse(done.answer) as { status: number; body: unknown }
    return json(kept.body, kept.status)
  }
  const result = await run()
  if (result.status < 300) {
    await db.prepare('INSERT INTO hook_operations (host_id, operation_id, answer, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(host.hostId, operationId, JSON.stringify(result), Date.now()).run()
  }
  return json(result.body, result.status)
}

function queue(env: Env, hostId: string) {
  return env.HOST_QUEUE.get(env.HOST_QUEUE.idFromName(hostId))
}

/** Marks a hook's admitted calls not yet started cancelled, and drops their queued deliveries; how many. */
async function cancelPending(env: Env, hook: Hook): Promise<number> {
  const { results } = await env.DB.prepare(`SELECT call_id FROM hook_calls WHERE hook_id = ? AND state IN ${PENDING}`).bind(hook.hook_id).all<{ call_id: string }>()
  if (results.length === 0) return 0
  await env.DB.prepare(`UPDATE hook_calls SET state = 'cancelled', reason = 'stopped' WHERE hook_id = ? AND state IN ${PENDING}`).bind(hook.hook_id).run()
  await queue(env, hook.host_id).cancelEvents(results.map((row) => row.call_id))
  return results.length
}

/** The machine's webhook routes, under its connector credential. */
export async function webhookRoutes(env: Env, host: HostIdentity, request: Request, path: string, body: Body): Promise<Response> {
  if (!env.TOKEN_KEY) {
    return refuse(404, 'not_found')
  }
  await ensureSchema(env.DB)
  const origin = new URL(request.url).origin
  const method = request.method
  if (path === WEBHOOK_ROUTE_ROOTS.hooks && method === 'POST') {
    const mint = await body(WebhookMintRequestSchema)
    if (mint instanceof Response) return mint
    return operation(env.DB, host, mint.operationId, async () => {
      const hookId = `wh_${randomAlnum(16)}`
      const key = newKey()
      await env.DB
        .prepare(
          `INSERT INTO hooks (hook_id, account_id, host_id, bot_id, automation_id, state, epoch, key_hash, key_sealed, key_generation, created_at)
           VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, 1, ?)`
        )
        .bind(hookId, host.accountId, host.hostId, mint.botId, mint.automationId, await sha256Base64Url(key), await boxSeal(env.TOKEN_KEY!, key), Date.now())
        .run()
      return { status: 200, body: await view(env.DB, (await hookOf(env.DB, hookId))!, origin) }
    })
  }
  if (path === WEBHOOK_ROUTE_ROOTS.hooks && method === 'GET') {
    const botId = new URL(request.url).searchParams.get('botId') ?? ''
    const { results } = await env.DB.prepare('SELECT * FROM hooks WHERE host_id = ? AND bot_id = ? ORDER BY created_at').bind(host.hostId, botId).all<Hook>()
    const hooks = []
    for (const hook of results) hooks.push(await view(env.DB, hook, origin))
    return json({ hooks })
  }
  const callRoute = new RegExp(`^${WEBHOOK_ROUTE_ROOTS.calls}/([^/]+)/(envelope|start)$`).exec(path)
  if (callRoute) {
    return callRoutes(env, host, callRoute[1]!, callRoute[2] as 'envelope' | 'start', method, body)
  }
  const hookRoute = new RegExp(`^${WEBHOOK_ROUTE_ROOTS.hooks}/([^/]+)(/(state|reveal|rotate|secret|sample|calls))?$`).exec(path)
  if (!hookRoute) {
    return refuse(404, 'not_found')
  }
  const hook = WEBHOOK_HOOK_ID_PATTERN.test(hookRoute[1]!) ? await hookOf(env.DB, hookRoute[1]!) : null
  // Another host's hook is no hook at all here.
  if (!hook || hook.host_id !== host.hostId) {
    return refuse(404, 'webhook_not_found')
  }
  const tail = hookRoute[3]
  if (!tail && method === 'GET') {
    return json(await view(env.DB, hook, origin))
  }
  if (!tail && method === 'DELETE') {
    await cancelPending(env, hook)
    await env.DB.batch([
      env.DB.prepare('DELETE FROM hooks WHERE hook_id = ?').bind(hook.hook_id),
      // Its calls (and their stored envelopes) and refusal counts go with it: nothing reads them after.
      env.DB.prepare('DELETE FROM hook_calls WHERE hook_id = ?').bind(hook.hook_id),
      env.DB.prepare('DELETE FROM hook_refusals WHERE hook_id = ?').bind(hook.hook_id),
      env.DB.prepare('INSERT INTO hook_tombstones (hook_id, host_id, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(hook.hook_id, hook.host_id, Date.now())
    ])
    return noContent()
  }
  if (tail === 'state' && method === 'PUT') {
    const change = await body(WebhookStateRequestSchema)
    if (change instanceof Response) return change
    return operation(env.DB, host, change.operationId, async () => {
      // A pause raises the epoch, so a call admitted before it never starts after it.
      if (change.state === 'paused' && hook.state !== 'paused') {
        await env.DB.prepare(`UPDATE hooks SET state = 'paused', epoch = epoch + 1 WHERE hook_id = ?`).bind(hook.hook_id).run()
      } else if (change.state === 'live' && hook.state === 'paused') {
        await env.DB.prepare(`UPDATE hooks SET state = 'live' WHERE hook_id = ?`).bind(hook.hook_id).run()
      }
      return { status: 200, body: await view(env.DB, (await hookOf(env.DB, hook.hook_id))!, origin) }
    })
  }
  if (tail === 'reveal' && method === 'POST') {
    const reveal = await body(WebhookRevealRequestSchema)
    if (reveal instanceof Response) return reveal
    const key = await boxOpen(env.TOKEN_KEY, hook.key_sealed)
    return key ? json({ key }) : refuse(503, 'unavailable')
  }
  if (tail === 'rotate' && method === 'POST') {
    const rotate = await body(WebhookRotateRequestSchema)
    if (rotate instanceof Response) return rotate
    return operation(env.DB, host, rotate.operationId, async () => {
      const key = newKey()
      const cancelled = rotate.stopNow ? await cancelPending(env, hook) : 0
      await env.DB
        .prepare(
          `UPDATE hooks SET key_hash = ?, key_sealed = ?, key_generation = key_generation + 1, previous_key_hash = ?, previous_key_expires_at = ?,
             epoch = epoch + ? WHERE hook_id = ?`
        )
        .bind(await sha256Base64Url(key), await boxSeal(env.TOKEN_KEY!, key), rotate.stopNow ? null : hook.key_hash, rotate.stopNow ? null : Date.now() + PREVIOUS_KEY_MS, rotate.stopNow ? 1 : 0, hook.hook_id)
        .run()
      return { status: 200, body: { cancelledCalls: cancelled } }
    })
  }
  if (tail === 'secret' && method === 'PUT') {
    const secret = await body(WebhookSecretRequestSchema)
    if (secret instanceof Response) return secret
    if ((secret.secret === undefined) === (secret.generate === undefined)) return refuse(400, 'invalid_request')
    return operation(env.DB, host, secret.operationId, async () => {
      const value = secret.secret ?? generateSecret(secret.adapter)
      await env.DB.prepare('UPDATE hooks SET adapter = ?, secret_sealed = ? WHERE hook_id = ?').bind(secret.adapter, await boxSeal(env.TOKEN_KEY!, value), hook.hook_id).run()
      return { status: 200, body: secret.generate ? { secret: value } : {} }
    })
  }
  if (tail === 'sample' && method === 'POST') {
    const sample = await body(WebhookSampleRequestSchema)
    if (sample instanceof Response) return sample
    return operation(env.DB, host, sample.operationId, async () => {
      const envelope: WebhookEnvelope = {
        receivedAt: Date.now(),
        contentType: 'application/json',
        headers: { 'content-type': 'application/json' },
        body: { kind: 'json', value: { sample: true, hookId: hook.hook_id } },
        truncated: false
      }
      const admitted = await admit(env, hook, envelope, { sample: true, signatureValid: true, dedupeKey: null })
      return { status: 200, body: { callId: admitted.callId } }
    })
  }
  if (tail === 'calls' && method === 'GET') {
    const { results: calls } = await env.DB
      .prepare('SELECT call_id, received_at, state, sample, run_id, reason FROM hook_calls WHERE hook_id = ? ORDER BY received_at DESC LIMIT ?')
      .bind(hook.hook_id, MAX_CALL_ROWS)
      .all<{ call_id: string; received_at: number; state: string; sample: number; run_id: string | null; reason: string | null }>()
    const { results: counted } = await env.DB
      .prepare('SELECT kind, minute, count FROM hook_refusals WHERE hook_id = ? ORDER BY minute DESC LIMIT ?')
      .bind(hook.hook_id, MAX_CALL_ROWS)
      .all<{ kind: string; minute: number; count: number }>()
    const rows = [
      ...calls.map((row) => ({
        kind: 'call' as const,
        callId: row.call_id,
        receivedAt: row.received_at,
        state: row.state,
        ...(row.sample ? { sample: true } : {}),
        ...(row.run_id ? { runId: row.run_id } : {}),
        ...(row.reason ? { reason: row.reason } : {})
      })),
      ...counted.map((row) => ({ kind: row.kind, minute: row.minute, count: row.count }))
    ].sort((a, b) => ('receivedAt' in b ? b.receivedAt : b.minute) - ('receivedAt' in a ? a.receivedAt : a.minute))
    return json({ calls: rows })
  }
  return refuse(404, 'not_found')
}

async function callRoutes(env: Env, host: HostIdentity, callId: string, route: 'envelope' | 'start', method: string, body: Body): Promise<Response> {
  const row = await env.DB
    .prepare('SELECT c.*, h.host_id, h.account_id, h.epoch AS hook_epoch FROM hook_calls c JOIN hooks h ON h.hook_id = c.hook_id WHERE c.call_id = ?')
    .bind(callId)
    .first<{ call_id: string; hook_id: string; host_id: string; account_id: string; state: string; run_id: string | null; epoch: number; hook_epoch: number; envelope: string }>()
  if (!row || row.host_id !== host.hostId) {
    return refuse(404, 'webhook_not_found')
  }
  if (route === 'envelope' && method === 'GET') {
    return json(JSON.parse(row.envelope))
  }
  if (route === 'start' && method === 'POST') {
    const start = await body(WebhookCallStartRequestSchema.partial({ runId: true }))
    if (start instanceof Response) return start
    const runId = start.runId ?? null
    if (row.state === 'started') {
      return row.run_id === runId || runId === null || row.run_id === null
        ? json({ started: true, ...(row.run_id ? { runId: row.run_id } : {}) })
        : json({ error: 'started_for_another_run', runId: row.run_id }, 409)
    }
    // Paused, stopped or rotated away since it was admitted: it never starts.
    if (!['queued', 'delivered'].includes(row.state) || row.epoch !== row.hook_epoch) {
      return json({ error: 'settled' }, 410)
    }
    const since = Date.now() - HOUR_MS
    const ran = await env.DB
      .prepare(
        `SELECT SUM(CASE WHEN c.hook_id = ? THEN 1 ELSE 0 END) AS hook, COUNT(*) AS account, MIN(c.received_at) AS oldest
         FROM hook_calls c JOIN hooks h ON h.hook_id = c.hook_id WHERE h.account_id = ? AND c.state = 'started' AND c.received_at > ?`
      )
      .bind(row.hook_id, row.account_id, since)
      .first<{ hook: number | null; account: number; oldest: number | null }>()
    const hookCap = Math.min(WEBHOOK_RUN_CAPS.hookDefault, Math.floor((WEBHOOK_RUN_CAPS.account * 2) / 3))
    if ((ran?.hook ?? 0) >= hookCap || (ran?.account ?? 0) >= WEBHOOK_RUN_CAPS.account) {
      return json({ started: false, retryAt: (ran?.oldest ?? Date.now()) + HOUR_MS })
    }
    const granted = await env.DB
      .prepare(`UPDATE hook_calls SET state = 'started', run_id = ? WHERE call_id = ? AND state IN ${PENDING}`)
      .bind(runId, row.call_id)
      .run()
    if ((granted.meta.changes ?? 0) > 0) {
      return json({ started: true, ...(runId ? { runId } : {}) })
    }
    // Another start took it first: the grant is that run's.
    const now = await env.DB.prepare('SELECT state, run_id FROM hook_calls WHERE call_id = ?').bind(row.call_id).first<{ state: string; run_id: string | null }>()
    return now?.state === 'started' && (now.run_id === runId || runId === null || now.run_id === null)
      ? json({ started: true, ...(now.run_id ? { runId: now.run_id } : {}) })
      : now?.state === 'started'
        ? json({ error: 'started_for_another_run', runId: now.run_id }, 409)
        : json({ error: 'settled' }, 410)
  }
  return refuse(404, 'not_found')
}

async function count(env: Env, hookId: string, kind: 'refused' | 'duplicate' | 'over_budget'): Promise<void> {
  const minute = Math.floor(Date.now() / 60_000) * 60_000
  await env.DB
    .prepare('INSERT INTO hook_refusals (hook_id, kind, minute, count) VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1')
    .bind(hookId, kind, minute)
    .run()
  await pruneHook(env, hookId)
}

/** Records one admitted call and routes it to the hook's host: its id and the caller's status. */
async function admit(
  env: Env,
  hook: Hook,
  envelope: WebhookEnvelope,
  how: { sample: boolean; signatureValid: boolean; dedupeKey: string | null },
  filterBody?: unknown
): Promise<{ callId: string; status: 'queued' | 'ignored' | 'paused' | 'duplicate' }> {
  if (how.dedupeKey) {
    const earlier = await env.DB.prepare('SELECT call_id FROM hook_calls WHERE hook_id = ? AND dedupe_key = ?').bind(hook.hook_id, how.dedupeKey).first<{ call_id: string }>()
    if (earlier) {
      await count(env, hook.hook_id, 'duplicate')
      return { callId: earlier.call_id, status: 'duplicate' }
    }
  }
  const callId = `call_${randomAlnum(20)}`
  const paused = hook.state === 'paused'
  const status = paused
    ? 'paused'
    : await queue(env, hook.host_id).routeWebhook({
        hookId: hook.hook_id,
        callId,
        epoch: hook.epoch,
        sample: how.sample,
        view: { headers: envelope.headers, body: filterBody ?? envelope.body.value },
        receivedAt: envelope.receivedAt
      })
  const inserted = await env.DB
    .prepare(
      `INSERT INTO hook_calls (call_id, hook_id, received_at, state, sample, signature_valid, dedupe_key, epoch, envelope) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`
    )
    .bind(callId, hook.hook_id, envelope.receivedAt, status, how.sample ? 1 : 0, how.signatureValid ? 1 : 0, how.dedupeKey, hook.epoch, JSON.stringify(envelope))
    .run()
  if ((inserted.meta.changes ?? 0) === 0 && status === 'queued') {
    // Another call with the same dedupe key won the race; its delivery stands, this one goes.
    await queue(env, hook.host_id).cancelEvents([callId])
    return { callId, status: 'duplicate' }
  }
  if (hook.state === 'pending' && status === 'queued') {
    await env.DB.prepare(`UPDATE hooks SET state = 'live' WHERE hook_id = ? AND state = 'pending'`).bind(hook.hook_id).run()
  }
  await pruneHook(env, hook.hook_id)
  return { callId, status }
}

function parseBody(contentType: string | null, text: string): WebhookEnvelope['body'] {
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase()
  if (type === 'application/json' || type.endsWith('+json')) {
    try {
      return { kind: 'json', value: JSON.parse(text) as unknown }
    } catch {
      return { kind: 'text', value: text }
    }
  }
  if (type === 'application/x-www-form-urlencoded') {
    const value: Record<string, string | string[]> = {}
    for (const [key, entry] of new URLSearchParams(text)) {
      const had = value[key]
      value[key] = had === undefined ? entry : Array.isArray(had) ? [...had, entry] : [had, entry]
    }
    return { kind: 'form', value }
  }
  return { kind: 'text', value: text }
}

/** POST /hooks/<hookId>[/<key>]: a caller's call. */
export async function hookCall(env: Env, request: Request, path: string): Promise<Response> {
  if (!env.TOKEN_KEY) {
    return refuse(404, 'not_found')
  }
  const [hookId, pathKey, extra] = path.slice(WEBHOOK_PATH_PREFIX.length).split('/')
  if (!hookId || !WEBHOOK_HOOK_ID_PATTERN.test(hookId) || extra !== undefined) {
    return refuse(404, 'not_found')
  }
  if (request.method !== 'POST') {
    return refuse(405, 'method_not_allowed')
  }
  const hook = await hookOf(env.DB, hookId)
  if (!hook || hook.state === 'orphaned') {
    return refuse(404, 'not_found')
  }
  const key = pathKey ?? readBearer(request) ?? ''
  const keyHash = WEBHOOK_KEY_PATTERN.test(key) ? await sha256Base64Url(key) : ''
  const now = Date.now()
  const keyOk = keyHash !== '' && (keyHash === hook.key_hash || (keyHash === hook.previous_key_hash && (hook.previous_key_expires_at ?? 0) > now))
  if (!keyOk) {
    await count(env, hook.hook_id, 'refused')
    return refuse(401, 'invalid_key')
  }
  const limited = await hookLimitAnswer(env, hook.hook_id)
  if (limited) {
    await count(env, hook.hook_id, 'over_budget')
    return limited
  }
  const text = await readText(request, WEBHOOK_ENVELOPE_LIMITS.maxBodyBytes)
  if (text === null) {
    await count(env, hook.hook_id, 'refused')
    return refuse(413, 'request_too_large')
  }
  if (hook.adapter && hook.secret_sealed) {
    const secret = await boxOpen(env.TOKEN_KEY, hook.secret_sealed)
    if (!secret || !(await verifyAdapter(hook.adapter, secret, text, request.headers, now))) {
      await count(env, hook.hook_id, 'refused')
      return refuse(401, 'bad_signature')
    }
  }
  const headers: Record<string, string> = {}
  for (const [name, value] of request.headers) {
    if (keptHeader(name)) headers[name.toLowerCase()] = redactWebhookKeys(value).slice(0, WEBHOOK_ENVELOPE_LIMITS.maxHeaderValueLength)
  }
  const contentType = request.headers.get('content-type')
  const scrubbed = redactWebhookKeys(text)
  const whole = parseBody(contentType, scrubbed)
  const truncated = scrubbed.length > STORED_BODY_CHARS
  const envelope: WebhookEnvelope = {
    receivedAt: now,
    contentType: contentType ? contentType.slice(0, WEBHOOK_ENVELOPE_LIMITS.maxHeaderValueLength) : null,
    headers,
    body: truncated ? { kind: 'text', value: scrubbed.slice(0, STORED_BODY_CHARS) } : whole,
    truncated
  }
  const dedupeKey = (request.headers.get('webhook-id') ?? request.headers.get('x-github-delivery') ?? request.headers.get('idempotency-key'))?.slice(0, 200) ?? null
  const admitted = await admit(env, hook, envelope, { sample: false, signatureValid: hook.adapter !== null, dedupeKey }, whole.value)
  return json({ callId: admitted.callId, status: admitted.status })
}

/**
 * After a hello: a pending hook whose rule it lists is live, one whose rule it shows gone is
 * orphaned; the hooks deleted while it was away that it still lists come back as tombstones.
 */
export async function helloHooks(env: Env, host: HostIdentity, hello: ConnectorHelloRequest): Promise<string[]> {
  await ensureSchema(env.DB)
  const { results } = await env.DB.prepare(`SELECT hook_id, state FROM hooks WHERE host_id = ?`).bind(host.hostId).all<{ hook_id: string; state: string }>()
  const listed = new Set((hello.triggers ?? []).map((rule) => rule.id))
  for (const hook of results) {
    if (listed.has(webhookRuleId(hook.hook_id)) && (hook.state === 'pending' || hook.state === 'orphaned')) {
      await env.DB.prepare(`UPDATE hooks SET state = 'live' WHERE hook_id = ?`).bind(hook.hook_id).run()
    } else if (hook.state !== 'orphaned' && hook.state !== 'pending' && helloShowsHookRuleGone(hello, hook.hook_id)) {
      await env.DB.prepare(`UPDATE hooks SET state = 'orphaned' WHERE hook_id = ?`).bind(hook.hook_id).run()
    }
  }
  const { results: gone } = await env.DB.prepare('SELECT hook_id FROM hook_tombstones WHERE host_id = ?').bind(host.hostId).all<{ hook_id: string }>()
  const tombstones = gone.map((row) => row.hook_id).filter((hookId) => listed.has(webhookRuleId(hookId)) || (hello.unreadHookIds ?? []).includes(hookId))
  // A tombstone the hello no longer needs is forgotten.
  const settled = gone.map((row) => row.hook_id).filter((hookId) => !tombstones.includes(hookId))
  if (settled.length > 0) {
    await env.DB.prepare('DELETE FROM hook_tombstones WHERE host_id = ? AND hook_id IN (SELECT value FROM json_each(?))').bind(host.hostId, JSON.stringify(settled)).run()
  }
  return tombstones
}
