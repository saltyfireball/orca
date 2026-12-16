// Idempotency-Key replays and per-account write limits, both kept in D1.
import type { Env } from './env'
import { HttpError, json } from './http'

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{1,200}$/

/**
 * Runs `create` once per (account, scope, key); a replay with the same key gets the stored answer.
 * Without a key every call runs.
 */
export async function onceForKey(
  env: Env,
  owner: string,
  scope: string,
  key: string | null,
  create: () => Promise<{ status: number; body: unknown }>
): Promise<Response> {
  if (key === null) {
    const result = await create()
    return json(result.body, result.status)
  }
  if (!IDEMPOTENCY_KEY.test(key)) {
    throw new HttpError(400, 'invalid_idempotency_key', 'The Idempotency-Key header is not valid.')
  }
  const stored = await env.DB.prepare(
    'SELECT status, response FROM idempotency WHERE owner = ?1 AND scope = ?2 AND key = ?3'
  )
    .bind(owner, scope, key)
    .first<{ status: number; response: string }>()
  if (stored) {
    return json(JSON.parse(stored.response), stored.status)
  }
  const result = await create()
  await env.DB.prepare(
    `INSERT INTO idempotency (owner, scope, key, status, response, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO NOTHING`
  )
    .bind(owner, scope, key, result.status, JSON.stringify(result.body), new Date().toISOString())
    .run()
  return json(result.body, result.status)
}

/** Counts one write against the account's hourly budget; a 429 in the artifact API's shape past it. */
export async function takeWrite(
  env: Env,
  owner: string,
  bucket: string,
  limit: number,
  now = Date.now()
): Promise<void> {
  const windowSeconds = 3600
  const windowStart = Math.floor(now / 1000 / windowSeconds) * windowSeconds
  const row = await env.DB.prepare(
    `INSERT INTO rate_counts (owner, bucket, window_start, count) VALUES (?1, ?2, ?3, 1)
     ON CONFLICT (owner, bucket, window_start) DO UPDATE SET count = count + 1
     RETURNING count`
  )
    .bind(owner, bucket, windowStart)
    .first<{ count: number }>()
  if ((row?.count ?? 0) > limit) {
    const resetAt = new Date((windowStart + windowSeconds) * 1000)
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt.getTime() - now) / 1000))
    throw new HttpError(
      429,
      'artifact_rate_limited',
      'Too many shares from this account this hour.',
      {
        retryAfterSeconds,
        resetAt: resetAt.toISOString(),
        scope: 'account',
        limit,
        windowSeconds
      },
      { 'retry-after': String(retryAfterSeconds) }
    )
  }
}
