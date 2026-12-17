// BAD-1925: Blackfish login gives a relay token only to a caller that proves it holds the relay
// host's private key. A token request without the proof is answered 428 host_proof_required with a
// challenge (a nonce and a throwaway X25519 public key of the Worker's); the host answers
// HMAC-SHA256(X25519(its secret key, that key), label | nonce | relay host id) in a second request.
// The Worker side is cloud/apps/blackfish-login/src/relay-host-proof.ts. Upstream's sign-in service
// never answers 428, so this changes nothing there.
import { createHmac } from 'node:crypto'
import nacl from 'tweetnacl'
import { z } from 'zod'
import type { E2EEKeypair } from '../../runtime/rpc/server/pairing/e2ee-keypair'

export const RELAY_HOST_PROOF_STATUS = 428
/** The Worker's copy is HOST_PROOF_LABEL in cloud/apps/blackfish-login/src/relay-host-proof.ts. */
const HOST_PROOF_LABEL = 'blackfish-relay-host-proof/v1'

const ChallengeSchema = z.object({
  error: z.literal('host_proof_required'),
  challenge: z.object({
    nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    serverPublicKeyB64: z.string().min(1).max(64)
  })
})

export type RelayHostProof = { nonce: string; proof: string }

/** The answer to a challenge with the host's own key. Null for a key that gives no secret. */
export function answerRelayHostChallenge(
  keypair: Pick<E2EEKeypair, 'secretKey'>,
  relayHostId: string,
  challenge: { nonce: string; serverPublicKeyB64: string }
): RelayHostProof | null {
  const serverPublicKey = Uint8Array.from(Buffer.from(challenge.serverPublicKeyB64, 'base64'))
  if (serverPublicKey.length !== 32) {
    return null
  }
  const shared = nacl.scalarMult(keypair.secretKey, serverPublicKey)
  // A low-order key gives an all-zero secret anyone could compute; the Worker refuses it too.
  if (shared.every((byte) => byte === 0)) {
    return null
  }
  const proof = createHmac('sha256', shared)
    .update(`${HOST_PROOF_LABEL}\n${challenge.nonce}\n${relayHostId}`)
    .digest('base64url')
  return { nonce: challenge.nonce, proof }
}

/**
 * The proof for a relay token answer that asks for one, or null for any other answer. Reads a copy
 * of the body, so the caller can still cancel or read the original.
 */
export async function forkRelayHostProof(
  response: Response,
  keypair: Pick<E2EEKeypair, 'secretKey'>,
  relayHostId: string
): Promise<RelayHostProof | null> {
  if (response.status !== RELAY_HOST_PROOF_STATUS) {
    return null
  }
  let body: unknown
  try {
    body = await response.clone().json()
  } catch {
    return null
  }
  const parsed = ChallengeSchema.safeParse(body)
  return parsed.success
    ? answerRelayHostChallenge(keypair, relayHostId, parsed.data.challenge)
    : null
}
