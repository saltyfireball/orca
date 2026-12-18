// BAD-1888: the login Worker in workerd, driven the way the desktop drives it (profile-cloud-pkce.ts,
// profile-cloud-client.ts): the browser leg through GitHub, the code exchange, refresh rotation,
// revocation, the profile and org routes, the client probe and account deletion.
import { createRemoteJWKSet, decodeJwt, jwtVerify } from 'jose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { follow, pkce } from './browser'
import { startLoginWorker, type LoginWorker } from './harness'

const OWNER = { id: 4242, login: 'octo-owner', name: 'Octo Owner', email: 'owner@example.com' }
const STRANGER = { id: 777, login: 'someone-else', email: 'else@example.com' }
const isLoopback = (url: URL) => url.hostname === '127.0.0.1' && url.pathname === '/auth/callback'

let worker: LoginWorker

beforeAll(async () => {
  worker = await startLoginWorker()
})
afterAll(async () => {
  await worker?.close()
})
beforeEach(() => {
  worker.github.user = OWNER
})

const REDIRECT = 'http://127.0.0.1:53111/auth/callback'

function authorizeUrl(challenge: string, overrides: Record<string, string> = {}): string {
  const url = new URL(`${worker.url}/v1/desktop/auth/authorize`)
  const params = {
    client_id: 'orca-desktop',
    response_type: 'code',
    redirect_uri: REDIRECT,
    scope: 'openid profile email offline_access',
    nonce: 'nonce-1',
    state: 'state-1',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    local_profile_id: 'local-1',
    ...overrides
  }
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

async function post(path: string, body: unknown, accessToken?: string): Promise<Response> {
  return fetch(`${worker.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body)
  })
}

type SessionAnswer = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: { userId: string; cloudProfileId: string; email: string; displayName: string }
  organizations: unknown[]
  capabilities: { flags: Record<string, boolean>; refreshedAt: number }
  wakeToken?: { token: string; expiresAt: number }
}

async function signIn(machineId?: string): Promise<SessionAnswer> {
  const { verifier, challenge } = pkce()
  const landing = await follow(authorizeUrl(challenge), isLoopback)
  const back = new URL(landing.url)
  expect(back.searchParams.get('state')).toBe('state-1')
  const code = back.searchParams.get('code')
  expect(code).toBeTruthy()
  const response = await post('/v1/desktop/auth/session', {
    code,
    codeVerifier: verifier,
    nonce: 'nonce-1',
    redirectUri: REDIRECT,
    state: 'state-1',
    localProfileId: 'local-1',
    ...(machineId ? { machineId } : {})
  })
  expect(response.status).toBe(200)
  return (await response.json()) as SessionAnswer
}

describe('browser sign-in through GitHub', () => {
  it('returns a code to the loopback address and exchanges it for a session', async () => {
    const answer = await signIn('machine-abcdefghijklmnop')
    expect(answer.cloud.email).toBe(OWNER.email)
    expect(answer.cloud.displayName).toBe(OWNER.name)
    expect(answer.cloud.userId).toMatch(/^acct_/)
    expect(answer.organizations).toEqual([])
    // Every signed-in account gets Blackfish Relay (BAD-1930) and sharing bots with people (BAD-1957);
    // no team flags.
    expect(answer.capabilities.flags).toEqual({ 'relay.use': true, 'bots.teamSharing': true, 'connector.hostKey': true })
    expect(answer.expiresAt).toBeGreaterThan(Date.now())
    expect(answer.wakeToken?.token).toBeTruthy()
    const keys = createRemoteJWKSet(new URL(`${worker.url}/.well-known/jwks.json`))
    const { payload } = await jwtVerify(answer.accessToken, keys, { issuer: worker.url, audience: 'orca-share' })
    expect(payload).toMatchObject({ sub: answer.cloud.userId, prof: answer.cloud.cloudProfileId, github_id: '4242', purpose: 'access' })
  })

  it('a second sign-in by the same GitHub user is the same account', async () => {
    const first = await signIn()
    const second = await signIn()
    expect(second.cloud.userId).toBe(first.cloud.userId)
    expect(second.refreshToken).not.toBe(first.refreshToken)
  })

  it('refuses a wrong PKCE verifier, and a code is spent after one try', async () => {
    const { challenge } = pkce()
    const landing = await follow(authorizeUrl(challenge), isLoopback)
    const code = new URL(landing.url).searchParams.get('code')
    const attempt = { code, codeVerifier: pkce().verifier, nonce: 'nonce-1', redirectUri: REDIRECT, state: 'state-1' }
    expect((await post('/v1/desktop/auth/session', attempt)).status).toBe(400)
    const again = await post('/v1/desktop/auth/session', attempt)
    expect(await again.json()).toEqual({ error: 'invalid_grant' })
  })

  it('refuses a code redeemed with another redirect address or nonce', async () => {
    for (const change of [{ redirectUri: 'http://127.0.0.1:1/auth/callback' }, { nonce: 'other' }]) {
      const { verifier, challenge } = pkce()
      const landing = await follow(authorizeUrl(challenge), isLoopback)
      const code = new URL(landing.url).searchParams.get('code')
      const response = await post('/v1/desktop/auth/session', {
        code,
        codeVerifier: verifier,
        nonce: 'nonce-1',
        redirectUri: REDIRECT,
        state: 'state-1',
        ...change
      })
      expect(response.status).toBe(400)
    }
  })

  it('never sends a code anywhere but the loopback listener, nor for an unknown client', async () => {
    const { challenge } = pkce()
    const bad: Record<string, string>[] = [{ redirect_uri: 'https://attacker.example/cb' }, { client_id: 'not-ours' }]
    for (const overrides of bad) {
      const response = await fetch(authorizeUrl(challenge, overrides), { redirect: 'manual' })
      expect(response.status).toBe(400)
      expect(response.headers.get('location')).toBeNull()
    }
  })

  it('a GitHub user not on the allow-list gets a page, not a code', async () => {
    worker.github.user = STRANGER
    const { challenge } = pkce()
    const landing = await follow(authorizeUrl(challenge), isLoopback)
    expect(landing.response.status).toBe(403)
    expect(await landing.response.text()).toContain('someone-else')
    const accounts = await worker.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE github_id = ?').bind(STRANGER.id).first<{ n: number }>()
    expect(accounts?.n).toBe(0)
  })

  it('a no on GitHub goes back to the app as access_denied', async () => {
    worker.github.user = null
    const { challenge } = pkce()
    const landing = await follow(authorizeUrl(challenge), isLoopback)
    expect(new URL(landing.url).searchParams.get('error')).toBe('access_denied')
    expect(new URL(landing.url).searchParams.get('state')).toBe('state-1')
  })
})

describe('refresh rotation and revocation', () => {
  it('rotates the refresh token and keeps the account', async () => {
    const first = await signIn()
    const response = await post('/v1/desktop/auth/refresh', { refreshToken: first.refreshToken })
    const next = (await response.json()) as SessionAnswer
    expect(next.refreshToken).not.toBe(first.refreshToken)
    expect(next.cloud.userId).toBe(first.cloud.userId)
    expect(decodeJwt(next.accessToken).sid).toBe(decodeJwt(first.accessToken).sid)
  })

  it('a spent token replayed after the grace revokes the whole sign-in', async () => {
    const first = await signIn()
    const next = (await (await post('/v1/desktop/auth/refresh', { refreshToken: first.refreshToken })).json()) as SessionAnswer
    await worker.db.prepare('UPDATE refresh_tokens SET rotated_at = rotated_at - 120000 WHERE rotated_at IS NOT NULL').run()
    const replay = await post('/v1/desktop/auth/refresh', { refreshToken: first.refreshToken })
    expect(replay.status).toBe(401)
    expect(await replay.json()).toEqual({ error: 'invalid_refresh_token' })
    // The thief's replay also ends the rightful holder's newer token and its access token.
    expect((await post('/v1/desktop/auth/refresh', { refreshToken: next.refreshToken })).status).toBe(401)
    expect((await post('/v1/desktop/auth/capabilities', {}, next.accessToken)).status).toBe(401)
  })

  it('logout ends the refresh token and the access token at once', async () => {
    const answer = await signIn()
    expect((await post('/v1/desktop/auth/capabilities', {}, answer.accessToken)).status).toBe(200)
    expect((await post('/v1/desktop/auth/logout', { refreshToken: answer.refreshToken }, answer.accessToken)).status).toBe(200)
    expect((await post('/v1/desktop/auth/refresh', { refreshToken: answer.refreshToken })).status).toBe(401)
    expect((await post('/v1/desktop/auth/capabilities', {}, answer.accessToken)).status).toBe(401)
  })

  it('refuses an unknown refresh token with the code that signs the desktop out', async () => {
    const response = await post('/v1/desktop/auth/refresh', { refreshToken: 'bfr_nope' })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_refresh_token' })
  })
})

describe('account routes', () => {
  it('capabilities name the account; orgs do not exist; a new profile gets its own session', async () => {
    const answer = await signIn()
    const caps = (await (await post('/v1/desktop/auth/capabilities', {}, answer.accessToken)).json()) as SessionAnswer
    expect(caps.cloud.userId).toBe(answer.cloud.userId)
    expect(caps.capabilities.flags).toEqual({ 'relay.use': true, 'bots.teamSharing': true, 'connector.hostKey': true })
    expect((await post('/v1/desktop/auth/org', { orgId: 'org_1' }, answer.accessToken)).status).toBe(404)
    const created = await post('/v1/desktop/auth/profile', { name: 'Work', refreshToken: answer.refreshToken }, answer.accessToken)
    const profile = (await created.json()) as SessionAnswer
    expect(profile.cloud.userId).toBe(answer.cloud.userId)
    expect(profile.cloud.cloudProfileId).not.toBe(answer.cloud.cloudProfileId)
    const otherProof = await post('/v1/desktop/auth/profile', { refreshToken: profile.refreshToken }, answer.accessToken)
    expect(otherProof.status).toBe(403)
  })

  it('the client probe knows only the desktop client', async () => {
    expect((await fetch(`${worker.url}/v1/desktop/auth/clients/orca-desktop`)).status).toBe(200)
    expect((await fetch(`${worker.url}/v1/desktop/auth/clients/other`)).status).toBe(404)
  })

  it('deleting the account takes its sign-ins with it', async () => {
    worker.github.user = { id: 5151, login: 'octo-owner', email: 'renamed@example.com' }
    const answer = await signIn()
    const preview = await fetch(`${worker.url}/v1/desktop/account/deletion`, { headers: { authorization: `Bearer ${answer.accessToken}` } })
    expect(await preview.json()).toMatchObject({ email: 'renamed@example.com', blocked: false })
    const wrong = await post('/v1/desktop/account/deletion', { email: 'x@example.com', refreshToken: answer.refreshToken }, answer.accessToken)
    expect(wrong.status).toBe(400)
    const done = await post('/v1/desktop/account/deletion', { email: 'renamed@example.com', refreshToken: answer.refreshToken }, answer.accessToken)
    expect(await done.json()).toEqual({ status: 'deleting' })
    expect((await post('/v1/desktop/auth/refresh', { refreshToken: answer.refreshToken })).status).toBe(401)
    const left = await worker.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE github_id = 5151').first<{ n: number }>()
    expect(left?.n).toBe(0)
  })
})

describe('before GitHub is set up', () => {
  it('sends the app back with temporarily_unavailable instead of a broken GitHub page', async () => {
    const bare = await startLoginWorker({ withoutGitHub: true })
    try {
      const url = authorizeUrl(pkce().challenge).replace(worker.url, bare.url)
      const response = await fetch(url, { redirect: 'manual' })
      expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('temporarily_unavailable')
    } finally {
      await bare.close()
    }
  })
})
