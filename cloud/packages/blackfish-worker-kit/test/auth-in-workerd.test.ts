// The shared bearer check, run inside workerd (the Cloudflare Worker runtime) through the real
// wrangler local server: a token the login service would mint passes and names its account; every
// other token is refused with 401 and a fixed reason.
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestIssuer, startLocalWorker, type LocalWorker, type TestIssuer } from '../src/testing/index'

const AUDIENCE = 'blackfish-kit-fixture'
let worker: LocalWorker
let issuer: TestIssuer
let stranger: TestIssuer

beforeAll(async () => {
  issuer = await createTestIssuer()
  stranger = await createTestIssuer()
  worker = await startLocalWorker({
    config: join(import.meta.dirname, 'fixture', 'wrangler.jsonc'),
    vars: { DOMAIN: 'blackfish.example.test', JWKS: JSON.stringify(issuer.jwks), AUDIENCE, PURPOSE: 'relay' }
  })
})

afterAll(async () => {
  await worker?.dispose()
})

async function call(token?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await worker.fetch('/', token ? { headers: { authorization: `Bearer ${token}` } } : {})
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

describe('verifyBearer inside workerd', () => {
  it("accepts a login service token and answers for that token's account", async () => {
    const alice = await call(await issuer.sign({ sub: 'github:1001', audience: AUDIENCE, purpose: 'relay' }))
    const bob = await call(await issuer.sign({ sub: 'github:2002', audience: AUDIENCE, purpose: 'relay' }))
    expect(alice).toEqual({ status: 200, body: { account: 'github:1001' } })
    expect(bob).toEqual({ status: 200, body: { account: 'github:2002' } })
  })

  it('refuses a missing, foreign, expired, misaddressed or wrong-purpose token', async () => {
    const claims = { sub: 'github:1001', audience: AUDIENCE, purpose: 'relay' }
    expect((await call()).body.reason).toBe('missing')
    expect((await call('not-a-jwt')).body.reason).toBe('malformed')
    expect((await call(await stranger.sign(claims))).body.reason).toBe('bad-signature')
    expect((await call(await issuer.sign({ ...claims, expiresIn: Math.floor(Date.now() / 1000) - 3600 }))).body.reason).toBe('expired')
    expect((await call(await issuer.sign({ ...claims, audience: 'blackfish-other' }))).body.reason).toBe('bad-claims')
    expect((await call(await issuer.sign({ ...claims, purpose: 'connector' }))).body.reason).toBe('wrong-purpose')
    expect((await call(await stranger.sign(claims))).status).toBe(401)
  })

  it('refuses a token from another issuer signed with the right key', async () => {
    const token = await issuer.sign({
      sub: 'github:1001',
      audience: AUDIENCE,
      purpose: 'relay',
      issuer: 'https://login.example.test'
    })
    expect((await call(token)).body.reason).toBe('bad-claims')
  })
})
