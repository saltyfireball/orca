// Small crypto in WebCrypto (the Worker runtime): base64url, a box for what the cloud keeps
// encrypted at rest (TOKEN_KEY), and the connect-login seal in the exact format of the contract's
// connect-login-seal.ts, which the desktop opens with node:crypto.

export function toBase64Url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) {
    text += String.fromCharCode(byte)
  }
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const raw = atob(padded)
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index++) {
    bytes[index] = raw.charCodeAt(index)
  }
  return bytes
}

/** 32 random bytes as base64url: the shape of a connect trip's state and result codes. */
export function randomCode(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return toBase64Url(bytes)
}

export async function sha256Base64Url(text: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const boxKeys = new Map<string, Promise<CryptoKey>>()

function boxKey(secret: string): Promise<CryptoKey> {
  let key = boxKeys.get(secret)
  if (!key) {
    const raw = fromBase64Url(secret)
    if (raw.length !== 32) {
      throw new Error('TOKEN_KEY must be 32 bytes, base64url')
    }
    key = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
    boxKeys.set(secret, key)
  }
  return key
}

/** AES-256-GCM under TOKEN_KEY: iv || ciphertext, base64url. */
export async function boxSeal(secret: string, plain: string): Promise<string> {
  const iv = new Uint8Array(12)
  crypto.getRandomValues(iv)
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(secret), new TextEncoder().encode(plain))
  return toBase64Url(concat(iv, new Uint8Array(sealed)))
}

/** The box's plain text, or null for anything this key did not seal. */
export async function boxOpen(secret: string, sealed: string): Promise<string | null> {
  try {
    const bytes = fromBase64Url(sealed)
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, await boxKey(secret), bytes.subarray(12))
    return new TextDecoder().decode(plain)
  } catch {
    return null
  }
}

const SEAL_INFO = new TextEncoder().encode('orca connect login v1')

/**
 * Seals a login to the desktop's X25519 key (raw, base64url): ephemeral key || iv || tag || ciphertext,
 * AES-256-GCM under HKDF-SHA256(X25519(ephemeral, recipient), salt = ephemeral || recipient).
 */
export async function sealConnectLogin(recipient: string, login: unknown): Promise<string> {
  const recipientRaw = fromBase64Url(recipient)
  const recipientKey = await crypto.subtle.importKey('raw', recipientRaw, { name: 'X25519' }, false, [])
  const ephemeral = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair
  const ephemeralRaw = new Uint8Array((await crypto.subtle.exportKey('raw', ephemeral.publicKey)) as ArrayBuffer)
  // The runtime reads `public` (WebCrypto's name); the workers types spell it `$public`.
  const algorithm = { name: 'X25519', public: recipientKey } as unknown as SubtleCryptoDeriveKeyAlgorithm
  const shared = await crypto.subtle.deriveBits(algorithm, ephemeral.privateKey, 256)
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: concat(ephemeralRaw, recipientRaw), info: SEAL_INFO },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  )
  const iv = new Uint8Array(12)
  crypto.getRandomValues(iv)
  // WebCrypto appends the 16-byte tag; the contract puts it before the ciphertext.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(login))))
  const tag = sealed.subarray(sealed.length - 16)
  return toBase64Url(concat(ephemeralRaw, iv, tag, sealed.subarray(0, sealed.length - 16)))
}
