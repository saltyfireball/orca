// BAD-1896. The senders whose signatures a hook checks natively (webhook-names.ts WEBHOOK_ADAPTERS),
// each over the raw body as its sender signs it, in constant time:
//   standard   Standard Webhooks: webhook-id, webhook-timestamp, webhook-signature `v1,<base64>`
//              (HMAC-SHA256 of `<id>.<timestamp>.<body>` under the whsec_ secret's bytes)
//   github     X-Hub-Signature-256: sha256=<hex>
//   linear     Linear-Signature: <hex>
//   sentry     Sentry-Hook-Signature: <hex>
//   stripe     Stripe-Signature: t=<seconds>,v1=<hex> (HMAC of `<t>.<body>`)
//   pagerduty  X-PagerDuty-Signature: v1=<hex>[,v1=<hex>]
import type { WebhookAdapterId } from '../../../packages/connector-contract/src/webhook-names'
import { fromBase64Url, toBase64Url } from './crypto'
import { freshTimestamp, hmacHex, sameHex, verifyGitHub, verifyLinear } from './ingress/verify'

async function hmacBase64(keyBytes: Uint8Array, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))
  let text = ''
  for (const byte of signature) text += String.fromCharCode(byte)
  return btoa(text)
}

const hexList = (header: string | null, prefix: string): string[] =>
  (header ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix))
    .map((part) => part.slice(prefix.length).toLowerCase())

async function anyHex(candidates: string[], secret: string, message: string): Promise<boolean> {
  if (candidates.length === 0) return false
  const expected = await hmacHex(secret, message)
  return candidates.some((given) => sameHex(given, expected))
}

/** Whether the call carries the sender's valid signature for this secret. */
export async function verifyAdapter(adapter: WebhookAdapterId, secret: string, body: string, headers: Headers, now = Date.now()): Promise<boolean> {
  switch (adapter) {
    case 'standard': {
      const id = headers.get('webhook-id')
      const timestamp = headers.get('webhook-timestamp')
      if (!id || !timestamp || !freshTimestamp(Number(timestamp) * 1000, now)) return false
      const keyBytes = fromBase64Url(secret.replace(/^whsec_/, '').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))
      const expected = await hmacBase64(keyBytes, `${id}.${timestamp}.${body}`)
      return (headers.get('webhook-signature') ?? '')
        .split(' ')
        .map((part) => part.trim())
        .filter((part) => part.startsWith('v1,'))
        .some((part) => sameHex(part.slice(3), expected))
    }
    case 'github':
      return verifyGitHub(secret, body, headers.get('x-hub-signature-256'))
    case 'linear':
      return verifyLinear(secret, body, headers.get('linear-signature'))
    case 'sentry':
      return anyHex([(headers.get('sentry-hook-signature') ?? '').toLowerCase()].filter(Boolean), secret, body)
    case 'stripe': {
      const header = headers.get('stripe-signature')
      const t = hexList(header, 't=')[0]
      if (!t || !freshTimestamp(Number(t) * 1000, now)) return false
      return anyHex(hexList(header, 'v1='), secret, `${t}.${body}`)
    }
    case 'pagerduty':
      return anyHex(hexList(headers.get('x-pagerduty-signature'), 'v1='), secret, body)
  }
}

/** A new secret in the shape its sender takes. */
export function generateSecret(adapter: WebhookAdapterId): string {
  const bytes = new Uint8Array(adapter === 'standard' ? 24 : 32)
  crypto.getRandomValues(bytes)
  if (adapter === 'standard') {
    const b64 = toBase64Url(bytes).replace(/-/g, '+').replace(/_/g, '/')
    return `whsec_${b64}${'='.repeat((4 - (b64.length % 4)) % 4)}`
  }
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Headers a stored call never keeps: credentials, signatures, cookies and what a proxy added. */
export function keptHeader(name: string): boolean {
  return !/^(authorization|proxy-authorization|cookie|set-cookie|x-hub-signature.*|.*signature.*|cf-.*|x-forwarded-.*|x-real-ip|true-client-ip|forwarded|via|x-amz-.*|x-api-key|x-.*-token)$/i.test(name)
}
