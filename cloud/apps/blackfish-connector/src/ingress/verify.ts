// HMAC-SHA256 checks for the three sources' webhook signatures, in constant time.
export async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message))
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false
  }
  let diff = 0
  for (let index = 0; index < a.length; index++) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index)
  }
  return diff === 0
}

/** GitHub: `X-Hub-Signature-256: sha256=<hex>` over the raw body. */
export async function verifyGitHub(secret: string, body: string, header: string | null): Promise<boolean> {
  const given = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '')?.[1]?.toLowerCase()
  return given !== undefined && sameHex(given, await hmacHex(secret, body))
}

/** Linear: `Linear-Signature: <hex>` over the raw body. */
export async function verifyLinear(secret: string, body: string, header: string | null): Promise<boolean> {
  const given = /^([0-9a-f]{64})$/i.exec(header ?? '')?.[1]?.toLowerCase()
  return given !== undefined && sameHex(given, await hmacHex(secret, body))
}

/** Slack: `X-Slack-Signature: v0=<hex>` over `v0:<timestamp>:<body>`. */
export async function verifySlack(secret: string, body: string, timestamp: string | null, header: string | null): Promise<boolean> {
  const given = /^v0=([0-9a-f]{64})$/i.exec(header ?? '')?.[1]?.toLowerCase()
  return given !== undefined && timestamp !== null && sameHex(given, await hmacHex(secret, `v0:${timestamp}:${body}`))
}

// Linear and Slack sign a timestamp; a request older than this is a replay.
export const MAX_SIGNED_AGE_MS = 5 * 60 * 1000

export function freshTimestamp(atMs: number, now = Date.now()): boolean {
  return Number.isFinite(atMs) && Math.abs(now - atMs) <= MAX_SIGNED_AGE_MS
}
