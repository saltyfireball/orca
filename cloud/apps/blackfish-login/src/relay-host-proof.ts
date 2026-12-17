// BAD-1925: a relay token goes only to a caller that proves it holds the relay host's private key,
// so another account that learns a host's public key cannot claim the host first. The host key is
// an X25519 (box) key, which signs nothing, so the proof is a key agreement: the Worker hands out a
// nonce with a throwaway X25519 public key of its own, the host answers
// HMAC-SHA256(X25519(host secret, that key), label | nonce | relay host id), and the Worker, which
// kept the throwaway private key with the nonce, works out the same value. Each challenge is one
// use, bound to the account and relay host that asked for it, and lives two minutes.
import { base64Bytes, base64Url, randomToken, sha256, timingSafeEqual } from './crypto'

export const HOST_PROOF_TTL_MS = 2 * 60_000
/** The desktop's copy is in src/main/fork/blackfish-cloud/relay-host-proof.ts. */
export const HOST_PROOF_LABEL = 'blackfish-relay-host-proof/v1'

export type HostChallenge = { nonce: string; serverPublicKeyB64: string; expiresAt: number }

type ChallengeRow = { account_id: string; relay_host_id: string; server_private_jwk: string; expires_at: number }

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary)
}

/** A new challenge for this account and relay host; expired ones are cleared on the way. */
export async function issueHostChallenge(
  db: D1Database,
  accountId: string,
  relayHostId: string,
  now: number
): Promise<HostChallenge> {
  const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  const publicRaw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  const nonce = randomToken(32)
  const expiresAt = now + HOST_PROOF_TTL_MS
  await db.batch([
    db.prepare('DELETE FROM relay_host_challenges WHERE expires_at <= ?').bind(now),
    db
      .prepare(
        'INSERT INTO relay_host_challenges (nonce_hash, account_id, relay_host_id, server_private_jwk, expires_at) VALUES (?, ?, ?, ?, ?)'
      )
      .bind(await sha256(nonce), accountId, relayHostId, JSON.stringify(privateJwk), expiresAt)
  ])
  return { nonce, serverPublicKeyB64: bytesToBase64(publicRaw), expiresAt }
}

/**
 * True when `proof` answers the challenge `nonce` this account was given for this relay host, with
 * the private key of `hostPublicKeyB64`. The challenge is spent by the attempt, right or wrong.
 */
export async function hostProofHolds(
  db: D1Database,
  input: { accountId: string; relayHostId: string; hostPublicKeyB64: string; nonce: string; proof: string },
  now: number
): Promise<boolean> {
  const row = await db
    .prepare(
      'DELETE FROM relay_host_challenges WHERE nonce_hash = ? RETURNING account_id, relay_host_id, server_private_jwk, expires_at'
    )
    .bind(await sha256(input.nonce))
    .first<ChallengeRow>()
  if (!row || row.expires_at <= now || row.account_id !== input.accountId || row.relay_host_id !== input.relayHostId) {
    return false
  }
  const hostKey = base64Bytes(input.hostPublicKeyB64)
  if (!hostKey || hostKey.length !== 32) {
    return false
  }
  try {
    const serverKey = await crypto.subtle.importKey('jwk', JSON.parse(row.server_private_jwk) as JsonWebKey, { name: 'X25519' }, false, [
      'deriveBits'
    ])
    const hostPublic = await crypto.subtle.importKey('raw', hostKey, { name: 'X25519' }, false, [])
    // Web Crypto refuses a low-order host key (an all-zero secret), which lands in the catch.
    // The runtime reads `public` (WebCrypto's name); the workers types spell it `$public`.
    const algorithm = { name: 'X25519', public: hostPublic } as unknown as SubtleCryptoDeriveKeyAlgorithm
    const shared = await crypto.subtle.deriveBits(algorithm, serverKey, 256)
    const mac = await crypto.subtle.importKey('raw', shared, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const message = new TextEncoder().encode(`${HOST_PROOF_LABEL}\n${input.nonce}\n${input.relayHostId}`)
    const expected = base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', mac, message)))
    return timingSafeEqual(expected, input.proof)
  } catch {
    return false
  }
}
