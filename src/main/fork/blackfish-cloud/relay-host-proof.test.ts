// BAD-1925: the desktop's relay token exchange answers Blackfish login's challenge once, with a
// proof the challenge's own key can check, and leaves every other answer as upstream reads it. The
// whole exchange against the real Worker is in blackfish-login-sign-in.test.ts.
import { createHmac, createPublicKey, diffieHellman, generateKeyPairSync } from 'node:crypto'
import nacl from 'tweetnacl'
import { describe, expect, it } from 'vitest'
import {
  deriveRelayHostId,
  exchangeRelayAuthorization,
  RelayHttpError
} from '../../runtime/mobile-cloud-relay/director/relay-http-client'

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

function hostKeypair() {
  const pair = nacl.box.keyPair()
  return {
    publicKey: pair.publicKey,
    secretKey: pair.secretKey,
    publicKeyB64: Buffer.from(pair.publicKey).toString('base64')
  }
}

function challengeKey() {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return { privateKey, serverPublicKeyB64: raw.toString('base64') }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('relay token exchange with a host key challenge', () => {
  it('answers the challenge once with an HMAC under the shared X25519 secret', async () => {
    const keypair = hostKeypair()
    const relayHostId = deriveRelayHostId(keypair.publicKey)
    const server = challengeKey()
    const nonce = 'n'.repeat(43)
    const bodies: Record<string, unknown>[] = []
    const fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return bodies.length === 1
        ? json(428, {
            error: 'host_proof_required',
            challenge: { nonce, serverPublicKeyB64: server.serverPublicKeyB64, expiresAt: 1 }
          })
        : json(200, { relayToken: 'token', expiresAt: 2 })
    }) as typeof globalThis.fetch

    const answer = await exchangeRelayAuthorization({
      endpoint: 'https://login.example.test/v1/desktop/auth/relay-token',
      accessToken: 'access',
      keypair,
      fetch
    })

    expect(answer).toEqual({ relayToken: 'token', expiresAt: 2 })
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toEqual({ relayHostId, hostPublicKeyB64: keypair.publicKeyB64 })
    const hostPublic = createPublicKey({
      key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(keypair.publicKey)]),
      format: 'der',
      type: 'spki'
    })
    const shared = diffieHellman({ privateKey: server.privateKey, publicKey: hostPublic })
    const expected = createHmac('sha256', shared)
      .update(`blackfish-relay-host-proof/v1\n${nonce}\n${relayHostId}`)
      .digest('base64url')
    expect(bodies[1]).toEqual({
      relayHostId,
      hostPublicKeyB64: keypair.publicKeyB64,
      hostProof: { nonce, proof: expected }
    })
  })

  it('reads any other 428, and a second challenge, as upstream does: a failed exchange', async () => {
    const keypair = hostKeypair()
    let calls = 0
    const plain = (async () => {
      calls += 1
      return json(428, { error: 'something_else' })
    }) as typeof globalThis.fetch
    const exchange = (fetch: typeof globalThis.fetch) =>
      exchangeRelayAuthorization({
        endpoint: 'https://login.example.test/v1/desktop/auth/relay-token',
        accessToken: 'access',
        keypair,
        fetch
      })
    await expect(exchange(plain)).rejects.toMatchObject({ statusCode: 428 })
    expect(calls).toBe(1)

    calls = 0
    const server = challengeKey()
    const always = (async () => {
      calls += 1
      return json(428, {
        error: 'host_proof_required',
        challenge: { nonce: 'm'.repeat(43), serverPublicKeyB64: server.serverPublicKeyB64 }
      })
    }) as typeof globalThis.fetch
    await expect(exchange(always)).rejects.toBeInstanceOf(RelayHttpError)
    expect(calls).toBe(2)
  })
})
