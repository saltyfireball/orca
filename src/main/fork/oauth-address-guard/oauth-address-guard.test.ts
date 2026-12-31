// BAD-2325: a direct sign-in request connects only to an address checked inside that connection. Real
// https servers on this machine; "public" names are answered with an address the check is told is public.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { secureOAuthFetch } from '../../bots/tool-oauth/secure-oauth-fetch'
import {
  type Cleanups,
  PROXY_ENV_KEYS,
  startConnectProxy,
  startHttpsServer
} from '../../network/node-env-proxy-fetch.test-fixture'
import type * as PublicIp from '../../network/public-ip-address'

const PUBLIC = '127.0.0.1'
const PRIVATE = '10.0.0.5'
// A test cannot listen on a public address, so this one loopback address stands for one.
vi.mock('../../network/public-ip-address', async (actual) => {
  const real = await actual<typeof PublicIp>()
  return { ...real, isPublicIpAddress: (ip: string) => ip === PUBLIC || real.isPublicIpAddress(ip) }
})

const HOST = 'app.example.test'
const cleanups: Cleanups = []
let seen: { url: string; method: string; body: string; host: string }[]
let port = 0

function answer(req: IncomingMessage, res: ServerResponse): void {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    seen.push({ url: req.url!, method: req.method!, body, host: req.headers.host! })
    if (req.url === '/hop') {
      res.writeHead(302, { location: `https://${HOST}:${port}/landed` }).end()
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    }
  })
}

/** Each look-up of the name takes the next answer; the last one repeats. */
function answering(...answers: string[]): { lookup: () => Promise<string[]>; count: () => number } {
  let asked = 0
  return {
    lookup: async () => [answers[Math.min(asked++, answers.length - 1)]!],
    count: () => asked
  }
}

beforeEach(async () => {
  seen = []
  for (const key of PROXY_ENV_KEYS) {
    vi.stubEnv(key, '')
  }
  port = await startHttpsServer(HOST, answer, cleanups)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

const signIn = (lookup: () => Promise<string[]>) =>
  secureOAuthFetch({ resource: `https://${HOST}:${port}/mcp`, lookup })

it('refuses a name that answers public when checked and private when connecting', async () => {
  // The app's own look-up, the check, then the connection.
  const { lookup, count } = answering(PUBLIC, PUBLIC, PRIVATE)
  await expect(signIn(lookup)(`https://${HOST}:${port}/token`)).rejects.toMatchObject({
    code: 'private-endpoint',
    origin: `https://${HOST}:${port}`
  })
  expect(count()).toBe(3)
  expect(seen).toEqual([])
})

it('checks the connection of a redirect in the same way', async () => {
  const { lookup } = answering(PUBLIC, PUBLIC, PUBLIC, PUBLIC, PRIVATE)
  await expect(signIn(lookup)(`https://${HOST}:${port}/hop`)).rejects.toMatchObject({
    code: 'private-endpoint'
  })
  expect(seen.map(({ url }) => url)).toEqual(['/hop'])
})

it('sends a normal sign-in request whole, and follows its redirect', async () => {
  const fetch = signIn(answering(PUBLIC).lookup)
  const reply = await fetch(`https://${HOST}:${port}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token' })
  })
  expect([reply.status, await reply.json()]).toEqual([200, { ok: true }])
  expect(await (await fetch(`https://${HOST}:${port}/hop`)).json()).toEqual({ ok: true })
  expect(seen).toEqual([
    { url: '/token', method: 'POST', body: 'grant_type=refresh_token', host: `${HOST}:${port}` },
    { url: '/hop', method: 'GET', body: '', host: `${HOST}:${port}` },
    { url: '/landed', method: 'GET', body: '', host: `${HOST}:${port}` }
  ])
})

it('leaves a request through a proxy to the proxy, which looks the name up itself', async () => {
  const proxy = await startConnectProxy({ [`${HOST}:${port}`]: port }, cleanups)
  vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${proxy.port}`)
  const { lookup, count } = answering(PRIVATE)
  expect(await (await signIn(lookup)(`https://${HOST}:${port}/token`)).json()).toEqual({ ok: true })
  expect(proxy.connects).toEqual([`${HOST}:${port}`])
  expect(count()).toBe(0)
})
