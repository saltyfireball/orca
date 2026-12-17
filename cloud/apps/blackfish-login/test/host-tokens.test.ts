// BAD-1888: relay and connector tokens carry the claims upstream's relay and connector-wake verify
// (cloud/apps/relay/src/authentication/relay-token-verifier.ts, connector-wake/src/jwt.ts), and a host
// belongs to one account.
import { createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startLoginWorker, type LoginWorker } from './harness'
import { postJson, signInAs, type SessionAnswer } from './sign-in'

let worker: LoginWorker
beforeAll(async () => {
  worker = await startLoginWorker({ allowedUsers: 'host-owner, id:9002' })
})
afterAll(async () => {
  await worker?.close()
})

const OWNER = { id: 9001, login: 'Host-Owner', email: 'host@example.com' }
const OTHER = { id: 9002, login: 'other-person', email: 'other@example.com' }

type Host = { relayHostId: string; hostPublicKeyB64: string; privateKey: KeyObject }

function hostKey(): Host {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return {
    relayHostId: createHash('sha256').update(raw).digest('base64url').slice(0, 16),
    hostPublicKeyB64: raw.toString('base64'),
    privateKey
  }
}

/** What the request names: the host id and its public key, never the private key. */
const shown = (host: Host) => ({ relayHostId: host.relayHostId, hostPublicKeyB64: host.hostPublicKeyB64 })

type Challenge = { nonce: string; serverPublicKeyB64: string; expiresAt: number }

/** BAD-1925: asks without proof and returns the challenge the Worker answers with (428). */
async function challengeFor(host: Host, accessToken: string): Promise<Challenge> {
  const response = await postJson(worker, RELAY_TOKEN, shown(host), accessToken)
  expect(response.status).toBe(428)
  const body = (await response.json()) as { error: string; challenge: Challenge }
  expect(body.error).toBe('host_proof_required')
  return body.challenge
}

/** The host's answer: HMAC-SHA256(X25519(host secret, challenge key), label | nonce | host id). */
function answer(host: Host, challenge: Challenge, privateKey = host.privateKey): { nonce: string; proof: string } {
  const serverKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(challenge.serverPublicKeyB64, 'base64')]),
    format: 'der',
    type: 'spki'
  })
  const shared = diffieHellman({ privateKey, publicKey: serverKey })
  const proof = createHmac('sha256', shared)
    .update(`blackfish-relay-host-proof/v1\n${challenge.nonce}\n${host.relayHostId}`)
    .digest('base64url')
  return { nonce: challenge.nonce, proof }
}

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const RELAY_TOKEN = '/v1/desktop/auth/relay-token'

/** The whole exchange a host that holds its key makes. */
async function relayTokenWithProof(host: Host, accessToken: string): Promise<Response> {
  const challenge = await challengeFor(host, accessToken)
  return postJson(worker, RELAY_TOKEN, { ...shown(host), hostProof: answer(host, challenge) }, accessToken)
}

const keys = () => createRemoteJWKSet(new URL(`${worker.url}/.well-known/jwks.json`))

describe('relay tokens', () => {
  it('names the account, profile and relay host, for audience orca-relay', async () => {
    const session = await signInAs(worker, OWNER)
    const host = hostKey()
    const response = await relayTokenWithProof(host, session.accessToken)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { relayToken: string; expiresAt: number }
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'relayToken'])
    const { payload, protectedHeader } = await jwtVerify(body.relayToken, keys(), { issuer: worker.url, audience: 'orca-relay' })
    expect(protectedHeader.alg).toBe('ES256')
    expect(payload).toMatchObject({
      sub: session.cloud.userId,
      prof: session.cloud.cloudProfileId,
      relayHostId: host.relayHostId,
      purpose: 'host-control',
      github_id: '9001'
    })
    expect(body.expiresAt).toBe((payload.exp ?? 0) * 1000)
  })

  it('refuses a host id that is not the key it came with', async () => {
    const session = await signInAs(worker, OWNER)
    const response = await postJson(
      worker,
      '/v1/desktop/auth/relay-token',
      { relayHostId: hostKey().relayHostId, hostPublicKeyB64: hostKey().hostPublicKeyB64 },
      session.accessToken
    )
    expect(response.status).toBe(400)
  })

  it('another account cannot get a token for a host that is already someone else’s', async () => {
    const host = hostKey()
    const owner = await signInAs(worker, OWNER)
    expect((await relayTokenWithProof(host, owner.accessToken)).status).toBe(200)
    const other = await signInAs(worker, OTHER)
    const refused = await relayTokenWithProof(host, other.accessToken)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'host_owned_elsewhere' })
  })

  // BAD-1925: a relay token needs a proof over a fresh nonce made with the host's private key.
  describe('proof of the host key', () => {
    // One sign-in each, kept under the Worker's per-IP sign-in limit.
    let owner: SessionAnswer
    let other: SessionAnswer
    beforeAll(async () => {
      owner = await signInAs(worker, OWNER)
      other = await signInAs(worker, OTHER)
    })

    it('answers a request without proof with a challenge, and claims nothing', async () => {
      const host = hostKey()
      const challenge = await challengeFor(host, other.accessToken)
      expect(challenge.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(Buffer.from(challenge.serverPublicKeyB64, 'base64')).toHaveLength(32)
      expect(challenge.expiresAt).toBeGreaterThan(Date.now())
      expect((await relayTokenWithProof(host, owner.accessToken)).status).toBe(200)
    })

    it('a second account with only the public key cannot claim the host, and the owner still gets its token', async () => {
      const host = hostKey()
      const guessed = { ...shown(host), hostProof: answer(host, await challengeFor(host, other.accessToken), hostKey().privateKey) }
      const refused = await postJson(worker, RELAY_TOKEN, guessed, other.accessToken)
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({ error: 'host_proof_invalid' })
      const made = { ...shown(host), hostProof: { nonce: (await challengeFor(host, other.accessToken)).nonce, proof: 'A'.repeat(43) } }
      expect((await postJson(worker, RELAY_TOKEN, made, other.accessToken)).status).toBe(403)
      const first = await relayTokenWithProof(host, owner.accessToken)
      expect(first.status).toBe(200)
      const { relayToken } = (await first.json()) as { relayToken: string }
      const { payload } = await jwtVerify(relayToken, keys(), { issuer: worker.url, audience: 'orca-relay' })
      expect(payload).toMatchObject({ sub: owner.cloud.userId, relayHostId: host.relayHostId })
    })

    it('spends a challenge on its first answer, and binds it to the account and host that asked', async () => {
      const host = hostKey()
      const challenge = await challengeFor(host, owner.accessToken)
      const body = { ...shown(host), hostProof: answer(host, challenge) }
      expect((await postJson(worker, RELAY_TOKEN, body, owner.accessToken)).status).toBe(200)
      expect((await postJson(worker, RELAY_TOKEN, body, owner.accessToken)).status).toBe(403)

      // The owner's proof, sent by another account, is refused (and spends the challenge).
      const stolen = { ...shown(host), hostProof: answer(host, await challengeFor(host, owner.accessToken)) }
      expect((await postJson(worker, RELAY_TOKEN, stolen, other.accessToken)).status).toBe(403)
      expect((await postJson(worker, RELAY_TOKEN, stolen, owner.accessToken)).status).toBe(403)

      // A challenge given for one host does not answer for another, even one the caller holds.
      const second = hostKey()
      const forFirst = await challengeFor(host, owner.accessToken)
      const crossed = { ...shown(second), hostProof: answer(second, forFirst) }
      expect((await postJson(worker, RELAY_TOKEN, crossed, owner.accessToken)).status).toBe(403)
    })

    it('refuses a malformed proof', async () => {
      const body = { ...shown(hostKey()), hostProof: { nonce: 'short', proof: 'short' } }
      expect((await postJson(worker, RELAY_TOKEN, body, owner.accessToken)).status).toBe(400)
    })
  })

  it('needs a valid access token', async () => {
    expect((await postJson(worker, RELAY_TOKEN, shown(hostKey()), 'nope')).status).toBe(401)
  })
})

describe('connector tokens', () => {
  it('names the install for audience orca-connector, with a wake token beside it', async () => {
    const session = await signInAs(worker, OWNER)
    const machineId = 'install-0123456789abcdef'
    const response = await postJson(worker, '/v1/desktop/auth/connector-token', { machineId }, session.accessToken)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { connectorToken: string; expiresAt: number; wakeToken: { token: string } }
    const connector = await jwtVerify(body.connectorToken, keys(), { issuer: worker.url, audience: 'orca-connector' })
    expect(connector.payload).toMatchObject({ sub: session.cloud.userId, mid: machineId, purpose: 'connector', github_id: '9001' })
    const wake = await jwtVerify(body.wakeToken.token, keys(), { issuer: worker.url, audience: 'orca-connector-wake' })
    expect(wake.payload).toMatchObject({ sub: session.cloud.userId, mid: machineId, purpose: 'connector-wake' })
  })

  // BAD-1896: the connector resolves a bot share sent to an email to the account that verified it.
  it('carries the email GitHub verified, and none for an account without one', async () => {
    const session = await signInAs(worker, OWNER)
    const mint = async (accessToken: string, machineId: string) => {
      const response = await postJson(worker, '/v1/desktop/auth/connector-token', { machineId }, accessToken)
      expect(response.status).toBe(200)
      const body = (await response.json()) as { connectorToken: string }
      return (await jwtVerify(body.connectorToken, keys(), { issuer: worker.url, audience: 'orca-connector' })).payload
    }
    expect(await mint(session.accessToken, 'install-email-claim-0001')).toMatchObject({ email: 'host@example.com', email_verified: true })
    const quiet = await signInAs(worker, { id: OTHER.id, login: OTHER.login })
    const payload = await mint(quiet.accessToken, 'install-email-claim-0002')
    expect(payload.email).toBeUndefined()
    expect(payload.email_verified).toBeUndefined()
  })

  it('refuses a malformed install id and another account’s install', async () => {
    const owner = await signInAs(worker, OWNER)
    expect((await postJson(worker, '/v1/desktop/auth/connector-token', { machineId: 'short' }, owner.accessToken)).status).toBe(400)
    const machineId = 'install-owned-by-first-account'
    expect((await postJson(worker, '/v1/desktop/auth/connector-token', { machineId }, owner.accessToken)).status).toBe(200)
    const other = await signInAs(worker, OTHER)
    expect((await postJson(worker, '/v1/desktop/auth/connector-token', { machineId }, other.accessToken)).status).toBe(403)
  })
})
