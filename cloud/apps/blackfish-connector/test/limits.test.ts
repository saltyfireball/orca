// BAD-1918: the connector Worker's own limits, in workerd end to end over HTTP: login tokens must carry
// an expiry and a removed host key stops at once, every route but /health answers 429 past its rate
// limit, ingress refuses a missing signature before reading the body and stops reading at its cap,
// and stored webhook calls and refusal counts expire. Made-up addresses and secrets only.
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  WebhookCallsSchema,
  WebhookViewSchema
} from '../../../packages/connector-contract/src/webhook-routes'
// @ts-expect-error -- a plain .mjs list without types
import { RATE_LIMITS } from '../scripts/rate-limits.mjs'
import { helloBody } from './connector-client'
import { PACKAGE_DIR, startConnectorWorker, type LocalWorker } from './worker-harness'

const SLACK_SECRET = 'slack-signing-secret-for-limit-tests'
const GITHUB_SECRET = 'github-webhook-secret-for-limit-tests'
const TOKEN_KEY = Buffer.alloc(32, 9).toString('base64url')

let signingKey: CryptoKey
let jwks: string

beforeAll(async () => {
  const pair = await generateKeyPair('ES256')
  signingKey = pair.privateKey as CryptoKey
  jwks = JSON.stringify({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'ES256', use: 'sig' }]
  })
})

/** The bindings count in wall-clock minutes: start each limit test well inside one. */
async function freshWindow(): Promise<void> {
  const into = Date.now() % 60_000
  if (into > 45_000) {
    await new Promise((resolve) => setTimeout(resolve, 60_500 - into))
  }
}

const from = (ip: string, headers: Record<string, string> = {}) => ({
  'cf-connecting-ip': ip,
  ...headers
})

async function adminCall(
  worker: LocalWorker,
  ip: string,
  method: string,
  path: string,
  body?: unknown
) {
  const response = await fetch(`${worker.origin}${path}`, {
    method,
    headers: from(ip, {
      authorization: `Bearer ${worker.adminToken}`,
      'content-type': 'application/json'
    }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const text = await response.text()
  return { status: response.status, json: text ? (JSON.parse(text) as unknown) : undefined }
}

let ipCounter = 0
const nextIp = () => `198.51.100.${++ipCounter}`

async function keyedHost(worker: LocalWorker) {
  const accountId = `acct_l${++ipCounter}`
  expect(
    (await adminCall(worker, nextIp(), 'POST', '/admin/accounts', { id: accountId })).status
  ).toBe(200)
  const made = await adminCall(worker, nextIp(), 'POST', '/admin/hosts', {
    accountId,
    name: 'desk'
  })
  const { key, hostId } = made.json as { key: string; hostId: string }
  return { hostId, key }
}

/** A host's call from its own address each time, so only the per-host limit counts. */
function hostCall(worker: LocalWorker, key: string, method: string, path: string, body?: unknown) {
  return fetch(`${worker.origin}${path}`, {
    method,
    headers: from(nextIp(), { authorization: `Bearer ${key}`, 'content-type': 'application/json' }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
}

async function mintHook(worker: LocalWorker, key: string, operationId: string) {
  expect(
    (
      await hostCall(worker, key, 'PUT', '/v1/connector/hello', {
        ...helloBody([], ['trigger', 'webhook']),
        bots: [
          {
            id: 'bot-1',
            name: 'Reviewer',
            agent: 'claude',
            members: [],
            paused: false,
            handle: 'reviewer',
            sharedAppWorkspaces: []
          }
        ]
      })
    ).status
  ).toBe(200)
  const hook = WebhookViewSchema.parse(
    await (
      await hostCall(worker, key, 'POST', '/v1/connector/webhooks', {
        v: 1,
        operationId,
        automationId: 'auto-hook',
        botId: 'bot-1'
      })
    ).json()
  )
  const { key: hookKey } = (await (
    await hostCall(worker, key, 'POST', `/v1/connector/webhooks/${hook.hookId}/reveal`, { v: 1 })
  ).json()) as { key: string }
  return { hookId: hook.hookId, hookKey }
}

// Past the 1 MB cap of Slack, Linear and cloud-hosted webhooks (test/body-cap.test.ts shows it is not read).
const PAST_CAP = 'a'.repeat(2 * 1024 * 1024)

describe('the deployed limits', () => {
  it('wrangler.jsonc carries the one list, and the sweep runs hourly', () => {
    const local = JSON.parse(
      readFileSync(join(PACKAGE_DIR, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    ) as { ratelimits: unknown; triggers: unknown }
    expect(local.ratelimits).toEqual(RATE_LIMITS)
    expect(local.triggers).toEqual({ crons: ['17 * * * *'] })
  })
})

describe('tokens, body caps and stored calls', () => {
  let worker: LocalWorker
  beforeAll(async () => {
    worker = await startConnectorWorker({
      LOGIN_JWKS: jwks,
      TOKEN_KEY,
      SLACK_SIGNING_SECRET: SLACK_SECRET,
      GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
      WEBHOOK_KEEP_MS: '1500'
    })
  })
  afterAll(async () => {
    await worker?.stop()
  })

  const sign = (exp: number | null) => {
    const jwt = new SignJWT({ purpose: 'connector', mid: 'm'.repeat(20) })
      .setProtectedHeader({ alg: 'ES256', kid: 'test' })
      .setSubject('acct_token_1')
      .setIssuer('https://login.example.test')
      .setAudience('orca-connector')
      .setIssuedAt()
    return (exp === null ? jwt : jwt.setExpirationTime(exp)).sign(signingKey)
  }

  it('refuses a login token without exp or past it, and a removed host key at once', async () => {
    const links = async (token: string) =>
      (
        await fetch(`${worker.origin}/v1/connector/links`, {
          headers: from(nextIp(), { authorization: `Bearer ${token}` })
        })
      ).status
    expect(await links(await sign(Math.floor(Date.now() / 1000) + 300))).toBe(200)
    expect(await links(await sign(null))).toBe(401)
    expect(await links(await sign(Math.floor(Date.now() / 1000) - 120))).toBe(401)

    const { hostId, key } = await keyedHost(worker)
    expect(await links(key)).toBe(200)
    expect((await adminCall(worker, nextIp(), 'DELETE', `/admin/hosts/${hostId}`)).status).toBe(204)
    expect(await links(key)).toBe(401)
  })

  it('refuses a missing signature, and a body past the cap', async () => {
    const answer = async (path: string, headers: Record<string, string>, body = '{}') => {
      const response = await fetch(`${worker.origin}${path}`, {
        method: 'POST',
        headers: from(nextIp(), headers),
        body
      })
      return { status: response.status, body: (await response.json()) as unknown }
    }
    expect(
      await answer('/webhooks/github', {
        'x-github-event': 'issue_comment',
        'x-github-delivery': 'd-1'
      })
    ).toEqual({ status: 401, body: { error: 'bad_signature' } })
    expect(await answer('/webhooks/linear', {})).toEqual({
      status: 401,
      body: { error: 'bad_signature' }
    })
    expect(
      await answer('/webhooks/slack', {
        'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000))
      })
    ).toEqual({ status: 401, body: { error: 'bad_signature' } })
    const tooLarge = { status: 413, body: { error: 'request_too_large' } }
    expect(
      await answer(
        '/webhooks/slack',
        {
          'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)),
          'x-slack-signature': `v0=${'a'.repeat(64)}`
        },
        PAST_CAP
      )
    ).toEqual(tooLarge)
    expect(
      await answer('/webhooks/linear', { 'linear-signature': 'a'.repeat(64) }, PAST_CAP)
    ).toEqual(tooLarge)
    const { key } = await keyedHost(worker)
    const { hookId, hookKey } = await mintHook(worker, key, 'op-cap-1')
    expect(
      await answer(`/hooks/${hookId}/${hookKey}`, { 'content-type': 'application/json' }, PAST_CAP)
    ).toEqual(tooLarge)
  })

  it('drops stored calls past their keep, and the refusal counts of minutes that ended before it', async () => {
    // A refusal in a minute's last moment is past its keep by the first look.
    await freshWindow()
    const { key } = await keyedHost(worker)
    const { hookId, hookKey } = await mintHook(worker, key, 'op-keep-1')
    const call = (path: string) =>
      fetch(`${worker.origin}${path}`, {
        method: 'POST',
        headers: from(nextIp(), { 'content-type': 'application/json' }),
        body: JSON.stringify({ n: 1 })
      })
    const history = async () =>
      WebhookCallsSchema.parse(
        await (await hostCall(worker, key, 'GET', `/v1/connector/webhooks/${hookId}/calls`)).json()
      ).calls
    const first = (await (await call(`/hooks/${hookId}/${hookKey}`)).json()) as { callId: string }
    expect((await call(`/hooks/${hookId}/orcawh_${'x'.repeat(43)}`)).status).toBe(401)
    const refusedAt = Date.now()
    expect((await history()).map((row) => row.kind).sort()).toEqual(['call', 'refused'])

    await new Promise((resolve) => setTimeout(resolve, 1_700))
    const second = (await (await call(`/hooks/${hookId}/${hookKey}`)).json()) as { callId: string }
    const kept = await history()
    expect(
      kept.filter((row) => row.kind === 'call').map((row) => row.kind === 'call' && row.callId)
    ).toEqual([second.callId])
    expect(kept.some((row) => row.kind === 'call' && row.callId === first.callId)).toBe(false)
    // The refused minute is kept until it ended more than the keep ago.
    expect(kept.some((row) => row.kind === 'refused')).toBe(true)
    const minuteEnds = Math.floor(refusedAt / 60_000) * 60_000 + 60_000
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, minuteEnds + 1_700 - Date.now()))
    )
    expect((await call(`/hooks/${hookId}/${hookKey}`)).status).toBe(200)
    expect((await history()).some((row) => row.kind === 'refused')).toBe(false)
  }, 120_000)
})

describe('rate limits', () => {
  let worker: LocalWorker
  beforeAll(async () => {
    worker = await startConnectorWorker(
      {
        LOGIN_JWKS: jwks,
        TOKEN_KEY,
        SLACK_SIGNING_SECRET: SLACK_SECRET,
        GITHUB_WEBHOOK_SECRET: GITHUB_SECRET
      },
      { rateLimits: { IP_LIMIT: 3, CONNECT_IP_LIMIT: 2, HOST_LIMIT: 4, HOOK_LIMIT: 2 } }
    )
  })
  afterAll(async () => {
    await worker?.stop()
  })
  beforeEach(freshWindow)

  it('answers 429 past the per-address limit on every route group, and never on /health', async () => {
    const statuses = async (ip: string, count: number, method: string, path: string) => {
      const out: number[] = []
      for (let i = 0; i < count; i++) {
        const response = await fetch(`${worker.origin}${path}`, {
          method,
          headers: from(ip),
          ...(method === 'POST' ? { body: '{}' } : {})
        })
        if (response.status === 429) {
          expect(response.headers.get('retry-after')).toBe('60')
          expect(await response.json()).toEqual({ error: 'rate_limited' })
        } else {
          await response.body?.cancel()
        }
        out.push(response.status)
      }
      return out
    }
    expect(await statuses('203.0.113.1', 4, 'GET', '/v1/connector/links')).toEqual([
      401, 401, 401, 429
    ])
    expect(await statuses('203.0.113.2', 4, 'POST', '/webhooks/github')).toEqual([
      401, 401, 401, 429
    ])
    expect(await statuses('203.0.113.3', 4, 'POST', '/webhooks/linear')).toEqual([
      401, 401, 401, 429
    ])
    expect(await statuses('203.0.113.4', 4, 'POST', '/webhooks/slack')).toEqual([
      401, 401, 401, 429
    ])
    expect(await statuses('203.0.113.5', 4, 'POST', '/webhooks/slack/interactions')).toEqual([
      401, 401, 401, 429
    ])
    expect(await statuses('203.0.113.6', 4, 'POST', `/hooks/hk_${'a'.repeat(20)}`)).toEqual([
      404, 404, 404, 429
    ])
    expect(await statuses('203.0.113.7', 3, 'GET', '/connect/github/callback')).toEqual([
      404, 404, 429
    ])
    expect(await statuses('203.0.113.8', 4, 'GET', '/admin/hosts/h/queue')).toEqual([
      401, 401, 401, 429
    ])
    // Another address goes on; health is never limited.
    expect(await statuses('203.0.113.9', 1, 'GET', '/v1/connector/links')).toEqual([401])
    expect(await statuses('203.0.113.1', 6, 'GET', '/health')).toEqual([
      200, 200, 200, 200, 200, 200
    ])
  })

  it("answers 429 past the per-host limit from any address, and past a hook's own limit", async () => {
    const { key } = await keyedHost(worker)
    const seen: number[] = []
    for (let i = 0; i < 5; i++) {
      const response = await hostCall(worker, key, 'GET', '/v1/connector/links')
      await response.body?.cancel()
      seen.push(response.status)
    }
    expect(seen).toEqual([200, 200, 200, 200, 429])

    const other = await keyedHost(worker)
    const { hookId, hookKey } = await mintHook(worker, other.key, 'op-limit-1')
    const calls: number[] = []
    for (let i = 0; i < 3; i++) {
      const response = await fetch(`${worker.origin}/hooks/${hookId}/${hookKey}`, {
        method: 'POST',
        headers: from(nextIp(), { 'content-type': 'application/json' }),
        body: '{}'
      })
      await response.body?.cancel()
      calls.push(response.status)
    }
    expect(calls).toEqual([200, 200, 429])
    const history = WebhookCallsSchema.parse(
      await (
        await hostCall(worker, other.key, 'GET', `/v1/connector/webhooks/${hookId}/calls`)
      ).json()
    ).calls
    expect(history.some((row) => row.kind === 'over_budget')).toBe(true)
  })
})
