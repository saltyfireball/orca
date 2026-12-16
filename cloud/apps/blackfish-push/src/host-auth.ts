// Host authentication, as upstream's gateway does it (cloud/apps/push/src/host-auth): the desktop
// proves it holds the X25519 key it pairs with by decrypting a challenge sealed to that key and
// answering with an HMAC over the transcript. No account is involved: a host is its key.
import { Buffer } from 'node:buffer'
import nacl from 'tweetnacl'
import {
  buildPushHostChallengePlaintext,
  buildPushHostProofMacInput,
  buildPushHostProofTranscript
} from '../../../packages/push-contract/src/push-host-proof-transcript'
import { PUSH_HOST_FINGERPRINT_LENGTH, PUSH_LIMITS } from '../../../packages/push-contract/src/push-limits'

export const FINGERPRINT = /^[A-Za-z0-9_-]{16}$/

// Rejects the many base64 spellings of the same bytes: a non-canonical encoding would change the
// transcript the host signs without changing the key.
export function decodeCanonicalBase64(value: string, expectedBytes: number): Uint8Array | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return null
  }
  const decoded = Buffer.from(value, 'base64')
  return decoded.byteLength === expectedBytes && decoded.toString('base64') === value ? new Uint8Array(decoded) : null
}

export async function sha256(value: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
}

export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
export const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')

/** The same derivation as the desktop's deriveRelayHostId: a host and a phone agree on it. */
export async function hostFingerprint(hostPublicKey: Uint8Array): Promise<string> {
  return b64url(await sha256(hostPublicKey)).slice(0, PUSH_HOST_FINGERPRINT_LENGTH)
}

export function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false
  }
  let diff = 0
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  }
  return diff === 0
}

export type IssuedChallenge = {
  response: {
    challengeId: string
    gatewayEphemeralPublicKeyB64: string
    nonceB64: string
    ciphertextB64: string
    expiresAt: number
  }
  hostFingerprint: string
  // Digest of the proof the secret produces, never of the secret: storage cannot forge a proof.
  proofDigest: string
}

// The challenge id carries the host's fingerprint so the session call reaches the host's object.
export function challengeHost(challengeId: string): string | null {
  const [fingerprint, rest] = challengeId.split('.', 2)
  return fingerprint && rest && FINGERPRINT.test(fingerprint) ? fingerprint : null
}

export async function issueChallenge(gatewayOrigin: string, hostPublicKey: Uint8Array, now: number): Promise<IssuedChallenge> {
  const fingerprint = await hostFingerprint(hostPublicKey)
  const ephemeral = nacl.box.keyPair()
  const challengeNonce = crypto.getRandomValues(new Uint8Array(nacl.box.nonceLength))
  const challengeSecret = crypto.getRandomValues(new Uint8Array(32))
  const challengeId = `${fingerprint}.${crypto.randomUUID()}`
  const expiresAt = now + PUSH_LIMITS.challengeTtlMs
  const transcript = buildPushHostProofTranscript({
    gatewayOrigin,
    gatewayEphemeralPublicKey: ephemeral.publicKey,
    challengeNonce,
    challengeId,
    issuedAt: now,
    expiresAt,
    hostFingerprint: fingerprint,
    hostPublicKey
  })
  const ciphertext = nacl.box(buildPushHostChallengePlaintext(transcript, challengeSecret), challengeNonce, hostPublicKey, ephemeral.secretKey)
  const key = await crypto.subtle.importKey('raw', challengeSecret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const expectedProof = new Uint8Array(await crypto.subtle.sign('HMAC', key, buildPushHostProofMacInput(transcript)))
  return {
    response: {
      challengeId,
      gatewayEphemeralPublicKeyB64: b64(ephemeral.publicKey),
      nonceB64: b64(challengeNonce),
      ciphertextB64: b64(ciphertext),
      expiresAt
    },
    hostFingerprint: fingerprint,
    proofDigest: b64url(await sha256(expectedProof))
  }
}

// A session token is 32 bytes, as the contract says: the host's fingerprint (12 bytes) then 20
// random bytes (160 bits), so a bearer reaches its host's object without a global index.
export function newSessionToken(fingerprint: string): string {
  const head = Buffer.from(fingerprint, 'base64url')
  const token = new Uint8Array(32)
  token.set(head, 0)
  token.set(crypto.getRandomValues(new Uint8Array(32 - head.byteLength)), head.byteLength)
  return b64url(token)
}

export function sessionHost(token: string): string | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return null
  }
  const fingerprint = Buffer.from(token, 'base64url').subarray(0, 12).toString('base64url')
  return FINGERPRINT.test(fingerprint) ? fingerprint : null
}
