// BAD-1895: abusive request rates get 429, per IP on the sign-in, token, refresh and server sign-in
// routes and per account wherever the account is known, through Cloudflare rate-limit bindings in
// workerd. Limits are lowered here only so a test stays short; the deployed ones are the same list.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error -- a plain .mjs script without types
import { deployConfig } from '../scripts/deploy-config.mjs'
import { RATE_LIMITS } from '../scripts/rate-limits.mjs'
import { pkce } from './browser'
import { startLoginWorker, type LoginWorker } from './harness'
import { signInAs } from './sign-in'

const OWNER = { id: 4101, login: 'octo-owner', email: 'owner@example.com' }
const OTHER = { id: 4102, login: 'octo-other', email: 'other@example.com' }

/** The bindings count in wall-clock minutes: start each test well inside one. */
async function freshWindow(): Promise<void> {
  const into = Date.now() % 60_000
  if (into > 45_000) {
    await new Promise((resolve) => setTimeout(resolve, 60_500 - into))
  }
}

function call(worker: LoginWorker, path: string, ip: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${worker.url}${path}`, {
    ...init,
    redirect: 'manual',
    headers: { 'cf-connecting-ip': ip, ...(init.headers as Record<string, string> | undefined) }
  })
}

const postFrom = (worker: LoginWorker, path: string, ip: string, body: unknown, token?: string) =>
  call(worker, path, ip, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  })

function authorizePath(): string {
  return `/v1/desktop/auth/authorize?${new URLSearchParams({
    client_id: 'orca-desktop',
    response_type: 'code',
    redirect_uri: 'http://127.0.0.1:53112/auth/callback',
    nonce: 'n',
    state: 's',
    code_challenge: pkce().challenge,
    code_challenge_method: 'S256'
  })}`
}

describe('the deployed limits', () => {
  it('wrangler.jsonc and the deploy config carry the one list', () => {
    const jsonc = readFileSync(join(import.meta.dirname, '../wrangler.jsonc'), 'utf8')
    const local = JSON.parse(jsonc.replace(/^\s*\/\/.*$/gm, '')) as { ratelimits: unknown }
    expect(local.ratelimits).toEqual(RATE_LIMITS)
    const deployed = deployConfig(
      { BLACKFISH_CLOUD_DOMAIN: 'blackfish.example', BLACKFISH_LOGIN_ALLOWED_USERS: 'x', BLACKFISH_LOGIN_GITHUB_CLIENT_ID: 'y' },
      'db'
    )
    expect(deployed.ratelimits).toEqual(RATE_LIMITS)
    expect(RATE_LIMITS.map((entry) => entry.name).sort()).toEqual(['ACCOUNT_LIMIT', 'SIGN_IN_IP_LIMIT', 'TOKEN_IP_LIMIT'])
  })
})

describe('per IP', () => {
  let worker: LoginWorker
  beforeAll(async () => {
    worker = await startLoginWorker({ rateLimits: { SIGN_IN_IP_LIMIT: 3, TOKEN_IP_LIMIT: 4 } })
    worker.github.user = OWNER
  })
  afterAll(async () => {
    await worker?.close()
  })
  beforeEach(freshWindow)

  it('authorize: the fourth sign-in from one address in a minute is a 429 page; another address goes on', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await call(worker, authorizePath(), '203.0.113.1')).status).toBe(302)
    }
    const refused = await call(worker, authorizePath(), '203.0.113.1')
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe('60')
    expect(refused.headers.get('content-type')).toContain('text/html')
    expect(await refused.text()).toContain('Too many sign-in attempts')
    expect((await call(worker, authorizePath(), '203.0.113.2')).status).toBe(302)
  })

  it('token and refresh: past the limit the answer is 429 rate_limited, never the 401 that signs out', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 3; i++) {
      statuses.push((await postFrom(worker, '/v1/desktop/auth/refresh', '203.0.113.10', { refreshToken: 'nope' })).status)
    }
    statuses.push((await postFrom(worker, '/v1/desktop/auth/session', '203.0.113.10', { code: 'x' })).status)
    expect(statuses).toEqual([401, 401, 401, 400])
    const refused = await postFrom(worker, '/v1/desktop/auth/refresh', '203.0.113.10', { refreshToken: 'nope' })
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe('60')
    expect(await refused.json()).toEqual({ error: 'rate_limited' })
    expect((await postFrom(worker, '/v1/desktop/auth/session', '203.0.113.10', { code: 'x' })).status).toBe(429)
  })

  it('server sign-in: requests and polls share the address limit, and the browser pages have theirs', async () => {
    const body = {
      clientId: 'orca-server',
      codeChallenge: pkce().challenge,
      codeChallengeMethod: 'S256',
      state: 's',
      nonce: 'n',
      scope: 'openid',
      machineLabel: 'box',
      machinePlatform: 'linux',
      localProfileId: 'p'
    }
    const started = await postFrom(worker, '/v1/server-sign-in/requests', '203.0.113.20', body)
    expect(started.status).toBe(201)
    const request = (await started.json()) as { requestId: string; claimToken: string; userCode: string }
    for (let i = 0; i < 3; i++) {
      expect((await postFrom(worker, '/v1/server-sign-in/requests/poll', '203.0.113.20', request)).status).toBe(200)
    }
    expect((await postFrom(worker, '/v1/server-sign-in/requests/poll', '203.0.113.20', request)).status).toBe(429)
    expect((await postFrom(worker, '/v1/server-sign-in/requests', '203.0.113.20', body)).status).toBe(429)

    const pageFrom = (ip: string) => call(worker, `/server-sign-in/start?code=${request.userCode}`, ip)
    for (let i = 0; i < 3; i++) {
      expect((await pageFrom('203.0.113.21')).status).toBe(302)
    }
    expect((await pageFrom('203.0.113.21')).status).toBe(429)
    expect((await call(worker, '/v1/desktop/auth/clients/orca-server', '203.0.113.20')).status).toBe(429)
  })

  it('health, discovery and the public keys are never limited', async () => {
    for (let i = 0; i < 6; i++) {
      expect((await call(worker, '/health', '203.0.113.30')).status).toBe(200)
      expect((await call(worker, '/.well-known/jwks.json', '203.0.113.30')).status).toBe(200)
    }
  })
})

describe('per account', () => {
  let worker: LoginWorker
  beforeAll(async () => {
    worker = await startLoginWorker({ allowedUsers: 'octo-owner,octo-other', rateLimits: { ACCOUNT_LIMIT: 6 } })
  })
  afterAll(async () => {
    await worker?.close()
  })
  beforeEach(freshWindow)

  it('one account over its limit gets 429 from any address, the next account does not, and its refresh token is kept', async () => {
    // Signing in counts twice (GitHub's return and the code exchange).
    const session = await signInAs(worker, OWNER)
    const statuses: number[] = []
    for (let i = 0; i < 4; i++) {
      statuses.push((await postFrom(worker, '/v1/desktop/auth/capabilities', `198.51.100.${i}`, {}, session.accessToken)).status)
    }
    expect(statuses).toEqual([200, 200, 200, 200])
    const refused = await postFrom(worker, '/v1/desktop/auth/relay-token', '198.51.100.50', {}, session.accessToken)
    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({ error: 'rate_limited' })

    const refresh = await postFrom(worker, '/v1/desktop/auth/refresh', '198.51.100.51', { refreshToken: session.refreshToken })
    expect(refresh.status).toBe(429)
    const kept = await worker.db
      .prepare('SELECT COUNT(*) AS n FROM refresh_tokens WHERE rotated_at IS NULL')
      .first<{ n: number }>()
    expect(kept?.n).toBe(1)

    const other = await signInAs(worker, OTHER)
    expect((await postFrom(worker, '/v1/desktop/auth/capabilities', '198.51.100.52', {}, other.accessToken)).status).toBe(200)
  })
})
