// Fork test (BAD-2185): a sign-in or key header never follows a redirect to another server.
// Real local servers; electron's net follows a redirect as Chromium was seen to, with every header.
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type NetOptions = { url: string; method?: string; redirect?: string }
type Hit = { server: string; method: string; path: string; secrets: string[]; body: string }

const { electronNet, chromium } = vi.hoisted(() => ({
  electronNet: { request: (_options: unknown): unknown => null },
  chromium: {
    fetch: (_url: string, _init?: RequestInit): Promise<Response> =>
      Promise.reject(new Error('unset'))
  }
}))
vi.mock('electron', () => ({
  net: { request: (options: unknown) => electronNet.request(options) },
  session: {
    defaultSession: {
      setProxy: async () => {},
      resolveProxy: async () => 'DIRECT',
      fetch: (url: string, init?: RequestInit) => chromium.fetch(url, init)
    }
  }
}))

import { electronHttpClient } from '../../host/electron-http-client'
import { fetchWithNodeEnvProxy } from '../../network/node-env-proxy-fetch'

type Reply = { status: number; headers: Record<string, string>; body: string }

function sendOnce(url: string, method: string, headers: Headers, body: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const sent = httpRequest(url, { method, headers: Object.fromEntries(headers) }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += String(chunk)))
      response.on('end', () => {
        const { location } = response.headers
        resolve({
          status: response.statusCode ?? 0,
          headers: location ? { location } : {},
          body: text
        })
      })
    })
    sent.on('error', reject)
    sent.end(body)
  })
}

async function followAsChromium(url: string, method: string, headers: Headers, body: string) {
  const reply = await sendOnce(url, method, headers, body)
  return reply.headers.location
    ? sendOnce(new URL(reply.headers.location, url).href, 'GET', headers, '')
    : reply
}

electronNet.request = (raw) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the options come from the real ClientRequest caller
  const options = raw as NetOptions
  const headers = new Headers()
  let body = ''
  const native = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        body += String(chunk)
        done()
      }
    }),
    { setHeader: (name: string, value: string) => headers.set(name, value), abort: () => {} }
  )
  native.on('finish', () => {
    const { url, method = 'GET' } = options
    const manual = options.redirect === 'manual'
    void (manual ? sendOnce : followAsChromium)(url, method, headers, body).then((reply) => {
      if (manual && reply.headers.location) {
        native.emit('redirect', reply.status, 'GET', reply.headers.location, reply.headers)
        return
      }
      native.emit(
        'response',
        Object.assign(Readable.from([reply.body]), {
          statusCode: reply.status,
          statusMessage: 'OK',
          headers: reply.headers
        })
      )
    })
  })
  return native
}
chromium.fetch = async (url, init) => {
  const reply = await followAsChromium(
    url,
    init?.method ?? 'GET',
    new Headers(init?.headers),
    typeof init?.body === 'string' ? init.body : ''
  )
  return new Response(reply.body, { status: reply.status })
}

const SECRETS = { Authorization: 'Bearer s', 'X-Api-Key': 'k', 'PRIVATE-TOKEN': 'p' }
const ALL = ['authorization', 'private-token', 'x-api-key']

let hits: Hit[] = []
let servers: ReturnType<typeof createServer>[] = []

async function serve(
  name: string,
  answer: (request: IncomingMessage, response: ServerResponse) => void
): Promise<string> {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += String(chunk)))
    request.on('end', () => {
      const { method = '', url: path = '' } = request
      const secrets = ALL.filter((header) => header in request.headers)
      hits.push({ server: name, method, path, secrets, body })
      answer(request, response)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP listener's address
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const clients = [
  ['desktop', (url: string, init: RequestInit) => electronHttpClient.fetch(url, init)],
  ['headless', (url: string, init: RequestInit) => fetchWithNodeEnvProxy(url, init, {})]
] as const

describe.each(clients)('a redirect on the %s client', (_name, fetchWith) => {
  let own = ''
  beforeEach(async () => {
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
      vi.stubEnv(key, '')
      vi.stubEnv(key.toLowerCase(), '')
    }
    hits = []
    const other = await serve('other', (request, response) => {
      if (request.url === '/back') {
        response.writeHead(302, { location: `${own}/landed` }).end()
      } else {
        response.end('there')
      }
    })
    own = await serve('own', (request, response) => {
      const to: Record<string, [number, string]> = {
        '/away': [302, `${other}/landed`],
        '/away-307': [307, `${other}/landed`],
        '/round': [302, `${other}/back`],
        '/moved': [302, '/landed'],
        '/loop': [302, '/loop']
      }
      const move = to[request.url ?? '']
      if (move) {
        response.writeHead(move[0], { location: move[1] }).end()
      } else {
        response.end('here')
      }
    })
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await Promise.all(servers.map((server) => new Promise((done) => server.close(done))))
    servers = []
  })

  const secretsSeen = () => hits.map((hit) => [hit.server, hit.path, hit.secrets])

  it('sends no sign-in or key to another server, nor again when that one sends it back', async () => {
    const answer = await fetchWith(`${own}/away`, { headers: SECRETS })
    expect(await answer.text()).toBe('there')
    await fetchWith(`${own}/round`, { headers: { 'X-Api-Key': 'k' } })
    expect(secretsSeen()).toEqual([
      ['own', '/away', ALL],
      ['other', '/landed', []],
      ['own', '/round', ['x-api-key']],
      ['other', '/back', []],
      ['own', '/landed', []]
    ])
  })

  it('keeps them on the same server', async () => {
    const answer = await fetchWith(`${own}/moved`, { headers: SECRETS })
    expect(await answer.text()).toBe('here')
    expect(secretsSeen()).toEqual([
      ['own', '/moved', ALL],
      ['own', '/landed', ALL]
    ])
  })

  it('sends the body on for a 307 and drops it for a 302', async () => {
    const post = { method: 'POST', headers: SECRETS, body: '{"a":1}' }
    await fetchWith(`${own}/away-307`, post)
    await fetchWith(`${own}/away`, post)
    expect(hits.filter((hit) => hit.server === 'other')).toEqual([
      { server: 'other', method: 'POST', path: '/landed', secrets: [], body: '{"a":1}' },
      { server: 'other', method: 'GET', path: '/landed', secrets: [], body: '' }
    ])
  })

  it('stops a redirect loop', async () => {
    await expect(fetchWith(`${own}/loop`, { headers: SECRETS })).rejects.toThrow(
      'Too many redirects'
    )
  })
})
