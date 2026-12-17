// Random tokens, hashes and the PKCE check, on Web Crypto only.
export function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** A random URL-safe token with `bytes` bytes of entropy. */
export function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return base64Url(new Uint8Array(digest))
}

/** RFC 7636 S256: the challenge is base64url(SHA-256(verifier)). */
export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    return false
  }
  return timingSafeEqual(await sha256(verifier), challenge)
}

export function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a)
  const right = new TextEncoder().encode(b)
  if (left.length !== right.length) {
    return false
  }
  let diff = 0
  for (let i = 0; i < left.length; i++) {
    diff |= left[i]! ^ right[i]!
  }
  return diff === 0
}

/** Standard base64 to bytes; null for anything that is not base64. */
export function base64Bytes(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(value), (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

/** The relay's host id for a public key: base64url(SHA-256(key bytes)), first 16 characters. */
export async function relayHostIdFor(publicKeyB64: string): Promise<string | null> {
  const bytes = base64Bytes(publicKeyB64)
  if (!bytes || bytes.length !== 32) {
    return null
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return base64Url(digest).slice(0, 16)
}

const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** A server sign-in code people read off a terminal: XXXX-XXXX, no 0/O or 1/I. */
export function userCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const chars = [...bytes].map((byte) => USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length])
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`
}
