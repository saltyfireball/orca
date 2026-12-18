// BAD-1961: a connector token goes only to a caller that proves it holds the install's connector host
// key, so another account that learns a machine id cannot claim the machine first and lock its owner
// out (host_owned_elsewhere). The desktop already signs this proof for any server that advertises
// connector.hostKey (src/main/connector-cloud/connector-host-key.ts signConnectorHostProof): an
// Ed25519 signature over the context, the account, the machine id, the public key, the time, a nonce
// and mint or reset. The first proven key is kept on the machine's host row; a later mint must sign
// with that key. Only the same account, signed in again just now, may replace it (reset).
import { z } from 'zod'
import { sha256 } from './crypto'

/** The desktop's copy is PROOF_CONTEXT in src/main/connector-cloud/connector-host-key.ts. */
export const CONNECTOR_PROOF_CONTEXT = 'orca-connector-host-proof/v1'
/** How far a proof's signedAt may be from the server's clock either way. */
export const CONNECTOR_PROOF_SKEW_MS = 5 * 60_000
/** A key replacement (reset) needs a sign-in no older than this. */
export const RECENT_SIGN_IN_MS = 15 * 60_000

const BASE64URL = /^[A-Za-z0-9_-]+$/

export const ConnectorHostProofSchema = z
  .object({
    // An Ed25519 public key (32 bytes) and signature (64 bytes), base64url without padding.
    publicKey: z.string().length(43).regex(BASE64URL),
    signedAt: z.number().int().positive(),
    nonce: z.string().min(16).max(64).regex(BASE64URL),
    signature: z.string().length(86).regex(BASE64URL),
    reset: z.literal(true).optional()
  })
  .strict()

export type ConnectorHostProof = z.infer<typeof ConnectorHostProofSchema>

function base64UrlBytes(value: string): Uint8Array {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4)
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
}

export type ProofVerdict = 'ok' | 'host_proof_invalid' | 'host_proof_stale' | 'host_proof_replayed'

/** Whether `proof` is this account's fresh, unspent signature for this machine with the key it names. */
export async function connectorProofHolds(
  db: D1Database,
  input: { accountId: string; machineId: string; proof: ConnectorHostProof },
  now: number
): Promise<ProofVerdict> {
  const { proof } = input
  if (Math.abs(now - proof.signedAt) > CONNECTOR_PROOF_SKEW_MS) {
    return 'host_proof_stale'
  }
  const message = [
    CONNECTOR_PROOF_CONTEXT,
    input.accountId,
    input.machineId,
    proof.publicKey,
    String(proof.signedAt),
    proof.nonce,
    proof.reset ? 'reset' : 'mint'
  ].join('\n')
  let valid = false
  try {
    const key = await crypto.subtle.importKey('raw', base64UrlBytes(proof.publicKey), { name: 'Ed25519' }, false, ['verify'])
    valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, base64UrlBytes(proof.signature), new TextEncoder().encode(message))
  } catch {
    valid = false
  }
  if (!valid) {
    return 'host_proof_invalid'
  }
  // Spent once: the same signed request sent again (by anyone) is refused.
  const [, spent] = await db.batch([
    db.prepare('DELETE FROM connector_proof_nonces WHERE expires_at <= ?').bind(now),
    db
      .prepare('INSERT INTO connector_proof_nonces (nonce_hash, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING')
      .bind(await sha256(`${input.machineId}\n${proof.nonce}`), proof.signedAt + 2 * CONNECTOR_PROOF_SKEW_MS)
  ])
  return (spent?.meta.changes ?? 0) > 0 ? 'ok' : 'host_proof_replayed'
}
