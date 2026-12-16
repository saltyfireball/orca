// APNs with token auth, as upstream's apns-client.ts, on WebCrypto and fetch. The payload is the one
// upstream sends (apnsBody): the phone reads `orca` for routing and dismissal, `aps` for the banner.
import { Buffer } from 'node:buffer'
import type { ApnsCredentials } from './env'
import { b64url, sha256 } from './host-auth'
import type { BlackfishPushNotification } from './messages'

export type ApnsEnvironment = 'sandbox' | 'production'

const APNS_HOSTS: Record<ApnsEnvironment, string> = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com'
}
const DEAD_TOKEN_REASONS = new Set(['BadDeviceToken', 'Unregistered'])
// Apple rejects a provider token older than an hour and throttles reissue under about 20 minutes.
export const APNS_TOKEN_ROTATION_MS = 50 * 60 * 1000

export type ProviderOutcome =
  | { status: 'sent' }
  | { status: 'dead'; reason: string }
  | { status: 'error'; reason: string; retryable: boolean; retryAfterMs?: number }

export type PushOrcaData = {
  kind?: 'alert' | 'dismiss' | 'badge'
  hostFingerprint: string
  worktreeId?: string
  paneKey?: string
  executionHost?: string
  notificationId?: string
  notificationSeq: number
  notificationEpoch: string
  source: string
  agentState: string | null
}

export function orcaData(notification: BlackfishPushNotification, hostFingerprint: string): PushOrcaData {
  return {
    ...(notification.kind ? { kind: notification.kind } : {}),
    hostFingerprint,
    ...(notification.paneKey === undefined ? {} : { paneKey: notification.paneKey }),
    ...(notification.worktreeId === undefined ? {} : { worktreeId: notification.worktreeId }),
    ...(notification.executionHost === undefined ? {} : { executionHost: notification.executionHost }),
    ...(notification.notificationId === undefined ? {} : { notificationId: notification.notificationId }),
    notificationSeq: notification.notificationSeq,
    notificationEpoch: notification.notificationEpoch,
    source: notification.source,
    agentState: notification.agentState
  }
}

/** The APNs JSON body; `badgeTotal` is the phone's summed Needs-you count (badge kind only). */
export function apnsBody(notification: BlackfishPushNotification, hostFingerprint: string, badgeTotal?: number): string {
  const kind = notification.kind ?? 'alert'
  const aps =
    kind === 'dismiss'
      ? { 'content-available': 1 }
      : kind === 'badge'
        ? { badge: badgeTotal ?? notification.badge ?? 0 }
        : {
            alert: { title: notification.title, body: notification.body },
            ...(notification.sound === false ? {} : { sound: 'default' }),
            'thread-id': hostFingerprint
          }
  return JSON.stringify({ aps, orca: orcaData(notification, hostFingerprint) })
}

export async function collapseId(notification: BlackfishPushNotification, hostFingerprint: string): Promise<string> {
  const identity =
    notification.notificationId === undefined ? [notification.notificationEpoch, notification.notificationSeq] : notification.notificationId
  return Buffer.from(await sha256(JSON.stringify([hostFingerprint, identity]))).toString('hex')
}

function pemBody(pem: string): Uint8Array {
  const base64 = pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '')
  return new Uint8Array(Buffer.from(base64, 'base64'))
}

// Per isolate: every host object in it shares one provider token per key.
const tokens = new Map<string, { token: string; issuedAtMs: number }>()

export async function apnsProviderToken(credentials: ApnsCredentials, nowMs: number): Promise<string> {
  const cacheKey = `${credentials.teamId}:${credentials.keyId}`
  const cached = tokens.get(cacheKey)
  if (cached && nowMs - cached.issuedAtMs < APNS_TOKEN_ROTATION_MS) {
    return cached.token
  }
  const key = await crypto.subtle.importKey('pkcs8', pemBody(credentials.keyPem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const encode = (value: object) => b64url(new TextEncoder().encode(JSON.stringify(value)))
  const signingInput = `${encode({ alg: 'ES256', kid: credentials.keyId })}.${encode({ iss: credentials.teamId, iat: Math.floor(nowMs / 1000) })}`
  // WebCrypto's ECDSA signature is already the raw r||s pair JWS wants.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput)))
  const token = `${signingInput}.${b64url(signature)}`
  tokens.set(cacheKey, { token, issuedAtMs: nowMs })
  return token
}

function retryAfterMs(value: string | null, nowMs: number): number | undefined {
  if (!value) {
    return undefined
  }
  const seconds = Number(value)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - nowMs
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined
}

export type ApnsSend = {
  credentials: ApnsCredentials
  topic: string
  // Tests only: a stand-in origin instead of Apple's.
  origin?: string
  device: { token: string; apnsEnvironment: ApnsEnvironment }
  notification: BlackfishPushNotification
  hostFingerprint: string
  expiresAt: number
  badgeTotal?: number
  nowMs: number
}

export async function sendApns(input: ApnsSend): Promise<ProviderOutcome> {
  const expiration = Math.floor(input.expiresAt / 1000)
  if (expiration * 1000 <= input.nowMs) {
    return { status: 'error', reason: 'expired', retryable: false }
  }
  const kind = input.notification.kind ?? 'alert'
  const silent = kind === 'dismiss'
  const headers: Record<string, string> = {
    authorization: `bearer ${await apnsProviderToken(input.credentials, input.nowMs)}`,
    'apns-topic': input.topic,
    'apns-push-type': silent ? 'background' : 'alert',
    'apns-priority': silent || kind === 'badge' ? '5' : '10',
    'apns-expiration': String(expiration),
    'content-type': 'application/json'
  }
  if (kind === 'alert') {
    headers['apns-collapse-id'] = await collapseId(input.notification, input.hostFingerprint)
  }
  const origin = input.origin ?? APNS_HOSTS[input.device.apnsEnvironment]
  let response: Response
  try {
    response = await fetch(`${origin}/3/device/${input.device.token}`, {
      method: 'POST',
      headers,
      body: apnsBody(input.notification, input.hostFingerprint, input.badgeTotal)
    })
  } catch (error) {
    return { status: 'error', reason: error instanceof Error ? error.name : 'transport_failed', retryable: true }
  }
  if (response.status === 200) {
    await response.body?.cancel()
    return { status: 'sent' }
  }
  const text = await response.text().catch(() => '')
  let reason = 'unparseable'
  try {
    const parsed = JSON.parse(text) as { reason?: unknown }
    reason = typeof parsed.reason === 'string' ? parsed.reason : 'unknown'
  } catch {}
  if (response.status === 410 || (response.status === 400 && DEAD_TOKEN_REASONS.has(reason))) {
    return { status: 'dead', reason }
  }
  const after = retryAfterMs(response.headers.get('retry-after'), input.nowMs)
  return {
    status: 'error',
    reason,
    retryable: response.status === 429 || response.status >= 500,
    ...(after === undefined ? {} : { retryAfterMs: after })
  }
}
