// One object per desktop host, named by its fingerprint. It holds what upstream's gateway keeps in
// Postgres for that host (cloud/apps/push/src): open challenges, the one live session, the phones
// registered to it, the event quota and the delivery queue, which its alarm drains to APNs.
// Hosts are independent: nothing here names an account or reaches another host's data.
import { DurableObject } from 'cloudflare:workers'
import { PUSH_LIMITS } from '../../../packages/push-contract/src/push-limits'
import { apnsCredentials, type Env } from './env'
import { sendApns, type ApnsEnvironment, type ProviderOutcome } from './apns'
import { b64url, constantTimeEqual, newSessionToken, sha256 } from './host-auth'
import type { BlackfishPushNotification, PushSendStatus } from './messages'

const SESSION_TTL_MS = PUSH_LIMITS.sessionTtlMs
const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000
const DELIVERY_BATCH = 50
const MAX_RETRY_DELAY_MS = 30_000

export type DeviceInput = { deviceId: string; platform: 'ios' | 'android'; token: string; apnsEnvironment?: ApnsEnvironment }
export type DeviceSummary = { registrationId: string; deviceId: string; platform: 'ios' | 'android'; dead: boolean }
export type SessionLookup = { ok: true } | { ok: false; reason: 'unknown_session' | 'session_expired' | 'rate_limited' }
export type ProofResult = { ok: true } | { ok: false; reason: 'unknown_challenge' | 'already_consumed' | 'expired' | 'proof_mismatch' }

type DeviceRow = { registration_id: string; device_id: string; platform: string; token: string; apns_environment: string | null; dead: number }
type QueueRow = { id: string; registration_id: string; payload: string; expires_at: number; attempts: number }

async function digest(value: string): Promise<string> {
  return b64url(await sha256(value))
}

export class PushHost extends DurableObject<Env> {
  private readonly sql: SqlStorage
  // Authenticated requests in the current minute (per host, as upstream's 600 a minute).
  private window = { startedAt: 0, count: 0 }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, proof_digest TEXT NOT NULL, expires_at INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (registration_id TEXT PRIMARY KEY, device_id TEXT NOT NULL UNIQUE, platform TEXT NOT NULL, token TEXT NOT NULL, apns_environment TEXT, dead INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (event_id TEXT PRIMARY KEY, kind TEXT NOT NULL, content_digest TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS recipients (event_id TEXT NOT NULL, registration_id TEXT NOT NULL, PRIMARY KEY (event_id, registration_id));
      CREATE TABLE IF NOT EXISTS queue (id TEXT PRIMARY KEY, registration_id TEXT NOT NULL, kind TEXT NOT NULL, notification_id TEXT, payload TEXT NOT NULL, due_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    `)
  }

  private fingerprint(): string {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'fingerprint'").toArray()[0]
    if (!row) {
      throw new Error('push_host_unnamed')
    }
    return row.value
  }

  private name(fingerprint: string): void {
    this.sql.exec("INSERT OR IGNORE INTO meta (key, value) VALUES ('fingerprint', ?)", fingerprint)
  }

  // ---------------- challenges and the session ----------------

  async storeChallenge(fingerprint: string, challengeId: string, proofDigest: string, expiresAt: number, nowMs: number): Promise<void> {
    this.name(fingerprint)
    // Rows outlive the expiry by the skew tolerance so a late proof reads as expired, not unknown.
    this.sql.exec('DELETE FROM challenges WHERE expires_at < ?', nowMs - PUSH_LIMITS.clockSkewToleranceMs)
    this.sql.exec('INSERT INTO challenges (id, proof_digest, expires_at) VALUES (?, ?, ?)', challengeId, proofDigest, expiresAt)
  }

  async consumeChallenge(challengeId: string, proofDigest: string | null, nowMs: number): Promise<ProofResult> {
    const row = this.sql.exec<{ proof_digest: string; expires_at: number; consumed: number }>('SELECT proof_digest, expires_at, consumed FROM challenges WHERE id = ?', challengeId).toArray()[0]
    if (!row) {
      return { ok: false, reason: 'unknown_challenge' }
    }
    if (row.consumed) {
      return { ok: false, reason: 'already_consumed' }
    }
    if (nowMs > row.expires_at) {
      return { ok: false, reason: 'expired' }
    }
    if (!proofDigest || !constantTimeEqual(proofDigest, row.proof_digest)) {
      return { ok: false, reason: 'proof_mismatch' }
    }
    this.sql.exec('UPDATE challenges SET consumed = 1 WHERE id = ?', challengeId)
    return { ok: true }
  }

  /** One live session per host, as upstream: a new one replaces the last. */
  async createSession(nowMs: number): Promise<{ sessionToken: string; expiresAt: number; hostFingerprint: string }> {
    const fingerprint = this.fingerprint()
    const sessionToken = newSessionToken(fingerprint)
    const expiresAt = nowMs + SESSION_TTL_MS
    this.sql.exec('DELETE FROM sessions')
    this.sql.exec('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)', await digest(sessionToken), expiresAt)
    return { sessionToken, expiresAt, hostFingerprint: fingerprint }
  }

  async resolveSession(sessionToken: string, nowMs: number): Promise<SessionLookup> {
    const row = this.sql.exec<{ expires_at: number }>('SELECT expires_at FROM sessions WHERE token_hash = ?', await digest(sessionToken)).toArray()[0]
    if (!row) {
      return { ok: false, reason: 'unknown_session' }
    }
    if (nowMs > row.expires_at) {
      return { ok: false, reason: 'session_expired' }
    }
    if (nowMs - this.window.startedAt >= 60_000) {
      this.window = { startedAt: nowMs, count: 0 }
    }
    this.window.count += 1
    if (this.window.count > PUSH_LIMITS.authenticatedRequestsPerMinutePerHost) {
      return { ok: false, reason: 'rate_limited' }
    }
    return { ok: true }
  }

  // ---------------- devices ----------------

  async registerDevice(input: DeviceInput, nowMs: number): Promise<{ ok: true; registrationId: string } | { ok: false }> {
    const existing = this.sql.exec<{ registration_id: string; token: string }>('SELECT registration_id, token FROM devices WHERE device_id = ?', input.deviceId).toArray()[0]
    if (existing) {
      // Stable registration ids keep the desktop's references across token rotation.
      this.sql.exec(
        'UPDATE devices SET platform = ?, token = ?, apns_environment = ?, dead = 0 WHERE registration_id = ?',
        input.platform,
        input.token,
        input.apnsEnvironment ?? null,
        existing.registration_id
      )
      if (existing.token !== input.token) {
        await this.phone(input.platform, existing.token).clear(this.fingerprint())
      }
      return { ok: true, registrationId: existing.registration_id }
    }
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM devices').one().n
    if (count >= PUSH_LIMITS.maxDevicesPerHost) {
      return { ok: false }
    }
    const registrationId = crypto.randomUUID()
    this.sql.exec(
      'INSERT INTO devices (registration_id, device_id, platform, token, apns_environment, dead, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
      registrationId,
      input.deviceId,
      input.platform,
      input.token,
      input.apnsEnvironment ?? null,
      nowMs
    )
    return { ok: true, registrationId }
  }

  async deleteDevice(registrationId: string): Promise<boolean> {
    const row = this.sql.exec<DeviceRow>('SELECT * FROM devices WHERE registration_id = ?', registrationId).toArray()[0]
    if (!row) {
      return false
    }
    this.sql.exec('DELETE FROM devices WHERE registration_id = ?', registrationId)
    this.sql.exec('DELETE FROM queue WHERE registration_id = ?', registrationId)
    await this.phone(row.platform, row.token).clear(this.fingerprint())
    return true
  }

  async listDevices(): Promise<DeviceSummary[]> {
    return this.sql
      .exec<DeviceRow>('SELECT * FROM devices ORDER BY created_at ASC LIMIT ?', PUSH_LIMITS.maxDevicesPerHost)
      .toArray()
      .map((row) => ({
        registrationId: row.registration_id,
        deviceId: row.device_id,
        platform: row.platform as 'ios' | 'android',
        dead: row.dead === 1
      }))
  }

  // ---------------- send and delivery ----------------

  async send(registrationIds: string[], notification: BlackfishPushNotification, nowMs: number): Promise<{ registrationId: string; status: PushSendStatus }[]> {
    const kind = notification.kind ?? 'alert'
    const eventId = await digest(JSON.stringify([kind, notification.notificationEpoch, notification.notificationSeq]))
    const { sound: _sound, kind: _kind, ...content } = notification
    const contentDigest = await digest(JSON.stringify({ kind, ...content }))
    this.sql.exec('DELETE FROM events WHERE created_at < ?', nowMs - EVENT_RETENTION_MS)
    this.sql.exec('DELETE FROM recipients WHERE event_id NOT IN (SELECT event_id FROM events)')
    const expiresAt = Math.min(notification.expiresAt ?? Number.MAX_SAFE_INTEGER, nowMs + PUSH_LIMITS.notificationTtlSeconds * 1000)
    const results: { registrationId: string; status: PushSendStatus }[] = []
    const event = this.sql.exec<{ content_digest: string }>('SELECT content_digest FROM events WHERE event_id = ?', eventId).toArray()[0]
    const eventStatus = ((): PushSendStatus | null => {
      if (event) {
        return event.content_digest === contentDigest ? null : 'error'
      }
      if (expiresAt <= nowMs) {
        return 'error'
      }
      const recent = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE kind = ? AND created_at > ?', kind, nowMs - PUSH_LIMITS.eventQuotaWindowMs).one().n
      return recent >= PUSH_LIMITS.hostEventsPerWindow ? 'rate_limited' : null
    })()
    let queued = false
    for (const registrationId of registrationIds) {
      const device = this.sql.exec<DeviceRow>('SELECT * FROM devices WHERE registration_id = ?', registrationId).toArray()[0]
      if (!device) {
        results.push({ registrationId, status: 'error' })
        continue
      }
      if (device.dead) {
        results.push({ registrationId, status: 'dead' })
        continue
      }
      if (eventStatus) {
        results.push({ registrationId, status: eventStatus })
        continue
      }
      if (!event) {
        this.sql.exec('INSERT OR IGNORE INTO events (event_id, kind, content_digest, created_at) VALUES (?, ?, ?, ?)', eventId, kind, contentDigest, nowMs)
      }
      const known = this.sql.exec('SELECT 1 FROM recipients WHERE event_id = ? AND registration_id = ?', eventId, registrationId).toArray().length > 0
      if (!known) {
        this.sql.exec('INSERT INTO recipients (event_id, registration_id) VALUES (?, ?)', eventId, registrationId)
        // A dismiss for an alert still waiting here cancels both: the banner never shows.
        const cancelled =
          kind === 'dismiss' &&
          this.sql.exec("DELETE FROM queue WHERE registration_id = ? AND kind = 'alert' AND notification_id = ? AND attempts = 0 RETURNING id", registrationId, notification.notificationId ?? '').toArray().length > 0
        if (!cancelled) {
          this.sql.exec(
            'INSERT INTO queue (id, registration_id, kind, notification_id, payload, due_at, expires_at, attempts) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
            crypto.randomUUID(),
            registrationId,
            kind,
            notification.notificationId ?? null,
            JSON.stringify(notification),
            nowMs,
            expiresAt
          )
          queued = true
        }
      }
      results.push({ registrationId, status: 'queued' })
    }
    if (queued) {
      await this.ctx.storage.setAlarm(nowMs)
    }
    return results
  }

  private phone(platform: string, token: string): DurableObjectStub<import('./push-phone').PushPhone> {
    return this.env.PUSH_PHONE.get(this.env.PUSH_PHONE.idFromName(`${platform}:${token}`))
  }

  private async deliver(row: QueueRow, device: DeviceRow, nowMs: number): Promise<ProviderOutcome> {
    const notification = JSON.parse(row.payload) as BlackfishPushNotification
    if (device.platform !== 'ios') {
      return { status: 'error', reason: 'fcm_not_configured', retryable: false }
    }
    const credentials = apnsCredentials(this.env)
    if (!credentials) {
      return { status: 'error', reason: 'apns_not_configured', retryable: false }
    }
    const fingerprint = this.fingerprint()
    const badgeTotal =
      notification.kind === 'badge' ? await this.phone(device.platform, device.token).setCount(fingerprint, notification.badge ?? 0, nowMs) : undefined
    return sendApns({
      credentials,
      topic: this.env.APNS_TOPIC,
      ...(this.env.APNS_ORIGIN ? { origin: this.env.APNS_ORIGIN } : {}),
      device: { token: device.token, apnsEnvironment: device.apns_environment === 'sandbox' ? 'sandbox' : 'production' },
      notification,
      hostFingerprint: fingerprint,
      expiresAt: row.expires_at,
      ...(badgeTotal === undefined ? {} : { badgeTotal }),
      nowMs
    })
  }

  async alarm(): Promise<void> {
    const nowMs = Date.now()
    const due = this.sql.exec<QueueRow>('SELECT id, registration_id, payload, expires_at, attempts FROM queue WHERE due_at <= ? ORDER BY due_at ASC LIMIT ?', nowMs, DELIVERY_BATCH).toArray()
    for (const row of due) {
      const device = this.sql.exec<DeviceRow>('SELECT * FROM devices WHERE registration_id = ?', row.registration_id).toArray()[0]
      if (!device || device.dead || row.expires_at <= nowMs) {
        this.sql.exec('DELETE FROM queue WHERE id = ?', row.id)
        continue
      }
      const outcome = await this.deliver(row, device, Date.now())
      if (outcome.status === 'dead') {
        this.sql.exec('UPDATE devices SET dead = 1 WHERE registration_id = ? AND token = ?', device.registration_id, device.token)
        this.sql.exec('DELETE FROM queue WHERE registration_id = ?', device.registration_id)
        continue
      }
      if (outcome.status === 'error' && outcome.retryable) {
        const attempts = row.attempts + 1
        const delay = Math.max(outcome.retryAfterMs ?? 0, Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** Math.min(attempts, 5)))
        this.sql.exec('UPDATE queue SET attempts = ?, due_at = ? WHERE id = ?', attempts, Date.now() + delay, row.id)
        continue
      }
      // Sent, or a failure retrying cannot fix. Logs carry no token, title, body or full fingerprint.
      if (outcome.status === 'error') {
        console.warn(JSON.stringify({ event: 'blackfish_push_delivery_failed', reason: outcome.reason, host: this.fingerprint().slice(0, 4) }))
      }
      this.sql.exec('DELETE FROM queue WHERE id = ?', row.id)
    }
    const next = this.sql.exec<{ due: number | null }>('SELECT MIN(due_at) AS due FROM queue').one().due
    if (next !== null) {
      await this.ctx.storage.setAlarm(Math.max(next, Date.now()))
    }
  }
}
