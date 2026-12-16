// BAD-1888: relay and connector tokens carry the claims upstream's relay and connector-wake verify
// (cloud/apps/relay/src/authentication/relay-token-verifier.ts, connector-wake/src/jwt.ts), and a host
// belongs to one account.
import { createHash, generateKeyPairSync } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startLoginWorker, type LoginWorker } from './harness'
import { postJson, signInAs } from './sign-in'

let worker: LoginWorker
beforeAll(async () => {
  worker = await startLoginWorker({ allowedUsers: 'host-owner, id:9002' })
})
afterAll(async () => {
  await worker?.close()
})

const OWNER = { id: 9001, login: 'Host-Owner', email: 'host@example.com' }
const OTHER = { id: 9002, login: 'other-person', email: 'other@example.com' }

function hostKey(): { relayHostId: string; hostPublicKeyB64: string } {
  const { publicKey } = generateKeyPairSync('x25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return {
    relayHostId: createHash('sha256').update(raw).digest('base64url').slice(0, 16),
    hostPublicKeyB64: raw.toString('base64')
  }
}

const keys = () => createRemoteJWKSet(new URL(`${worker.url}/.well-known/jwks.json`))

describe('relay tokens', () => {
  it('names the account, profile and relay host, for audience orca-relay', async () => {
    const session = await signInAs(worker, OWNER)
    const host = hostKey()
    const response = await postJson(worker, '/v1/desktop/auth/relay-token', host, session.accessToken)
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
    expect((await postJson(worker, '/v1/desktop/auth/relay-token', host, owner.accessToken)).status).toBe(200)
    const other = await signInAs(worker, OTHER)
    const refused = await postJson(worker, '/v1/desktop/auth/relay-token', host, other.accessToken)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'host_owned_elsewhere' })
  })

  it('needs a valid access token', async () => {
    expect((await postJson(worker, '/v1/desktop/auth/relay-token', hostKey(), 'nope')).status).toBe(401)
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
