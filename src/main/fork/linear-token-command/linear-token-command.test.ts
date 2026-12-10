// Linear from a token command (BAD-1387): the saved setting, the real command run in a shell, and the
// real Linear client against a local stub of Linear's GraphQL and OAuth token endpoints. Every key,
// client secret and token is a made-up value that only the stub knows.
import { createServer, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({ ...process.env })
}))

import { getClients, getStatus, testConnection } from '../../linear/accounts/linear-account-client'
import {
  forgetLinearTokenCommandKey,
  installForkLinearTokenCommandSource,
  LINEAR_TOKEN_COMMAND_WORKSPACE_ID,
  linearTokenCommandConnection
} from './linear-token-command-source'
import { linearTokenCommandConnectorDetail } from './linear-token-command-host'

const FAKE_KEY = 'lin_api_fakefakefakefakefakefake0001'
const ROTATED_KEY = 'lin_api_fakefakefakefakefakefake0002'
const FAKE_ACCESS_TOKEN = 'fakeaccesstokenfakeaccesstoken0003'
const CLIENT_ID = 'fakeclientidfakeclientid0004'
const CLIENT_SECRET = 'fakeclientsecretfakeclientsecret0005'
const APP_SCOPE = 'read,write'

let home: string
let server: Server
let stubBase: string
const seenKeys: string[] = []
const realFetch = globalThis.fetch

// The stub's token endpoint: each exchange gets a new token; a revoked one is refused.
const exchanges: { scope: string | null; grantType: string | null }[] = []
const issuedTokens = new Set<string>()
let tokenExpiresIn = 2_592_000

function acceptedAuthorization(key: string): 'user' | 'app' | null {
  if (key === FAKE_KEY || key === ROTATED_KEY || key === `Bearer ${FAKE_ACCESS_TOKEN}`) {
    return 'user'
  }
  return key.startsWith('Bearer ') && issuedTokens.has(key.slice('Bearer '.length)) ? 'app' : null
}

const ORG = { id: 'org-1', name: 'Example Org', urlKey: 'example' }

function graphqlAnswer(query: string, who: 'user' | 'app'): unknown {
  // Upstream 1.4.304's client reads the organization inside the viewer query.
  if (!query.includes('viewer')) {
    return { organization: { ...ORG, projectStatuses: [] } }
  }
  return who === 'app'
    ? {
        viewer: {
          id: 'app-1',
          displayName: 'Example Helper App',
          email: 'helper@example.test',
          organization: ORG
        }
      }
    : {
        viewer: {
          id: 'user-1',
          displayName: 'Pat Example',
          email: 'pat@example.test',
          organization: ORG
        }
      }
}

function answerTokenRequest(authorization: string, body: string, response: ServerResponse): void {
  const form = new URLSearchParams(body)
  exchanges.push({
    scope: form.get('scope'),
    grantType: form.get('grant_type')
  })
  const basic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
  if (authorization !== basic || form.get('grant_type') !== 'client_credentials') {
    response.statusCode = 401
    response.end(JSON.stringify({ error: 'invalid_client' }))
    return
  }
  const token = `fakeapptoken${String(exchanges.length).padStart(20, '0')}`
  issuedTokens.add(token)
  response.end(
    JSON.stringify({
      access_token: token,
      token_type: 'Bearer',
      expires_in: tokenExpiresIn,
      scope: form.get('scope')
    })
  )
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const key = String(request.headers.authorization ?? '')
      response.setHeader('content-type', 'application/json')
      if (request.url === '/oauth/token') {
        answerTokenRequest(key, body, response)
        return
      }
      seenKeys.push(key)
      const who = acceptedAuthorization(key)
      if (!who) {
        response.statusCode = 401
        response.end(
          JSON.stringify({
            errors: [
              {
                message: 'Authentication required',
                extensions: { type: 'authentication error' }
              }
            ]
          })
        )
        return
      }
      const query = String((JSON.parse(body) as { query?: string }).query ?? '')
      response.end(JSON.stringify({ data: graphqlAnswer(query, who) }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  stubBase = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
})

afterAll(() => {
  server.close()
})

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'linear-token-command-'))
  vi.stubEnv('HOME', home)
  // Every Linear request goes to the stub, never to Linear.
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    expect(url.startsWith('https://api.linear.app/')).toBe(true)
    return realFetch(`${stubBase}${new URL(url).pathname}`, init)
  })
  seenKeys.length = 0
  exchanges.length = 0
  issuedTokens.clear()
  tokenExpiresIn = 2_592_000
  forgetLinearTokenCommandKey()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(home, { recursive: true, force: true })
})

function saveCommand(command: string | undefined): void {
  installForkLinearTokenCommandSource(() => ({
    forkLinearTokenCommand: command
  }))
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

describe('forkLinearTokenCommand', () => {
  it("connects this host as the key's user and writes the key nowhere", async () => {
    saveCommand(`printf '%s\\n' ${FAKE_KEY}`)

    const status = await getStatus()
    expect(status.connected).toBe(true)
    expect(status.viewer).toMatchObject({
      id: LINEAR_TOKEN_COMMAND_WORKSPACE_ID,
      organizationName: 'Example Org',
      email: 'pat@example.test'
    })

    const [entry] = await getClients()
    expect(entry?.workspace.id).toBe(LINEAR_TOKEN_COMMAND_WORKSPACE_ID)
    expect((await entry!.client.viewer).displayName).toBe('Pat Example')
    expect(await testConnection()).toMatchObject({ ok: true })
    expect(seenKeys.length).toBeGreaterThan(0)
    expect(new Set(seenKeys)).toEqual(new Set([FAKE_KEY]))

    for (const file of filesUnder(home)) {
      expect(readFileSync(file, 'utf8')).not.toContain(FAKE_KEY)
    }
  })

  it('is not connected when the setting is unset or blank', async () => {
    saveCommand(undefined)
    expect((await getStatus()).connected).toBe(false)
    saveCommand('   ')
    expect((await getStatus()).connected).toBe(false)
    expect(seenKeys).toEqual([])
  })

  it('is not connected when the command fails, and its warning hides what it printed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    saveCommand(`echo ${FAKE_KEY} >&2; exit 3`)
    expect((await getStatus()).connected).toBe(false)
    const warned = warn.mock.calls.flat().join(' ')
    expect(warned).toContain('forkLinearTokenCommand')
    expect(warned).not.toContain(FAKE_KEY)
    expect(seenKeys).toEqual([])
    warn.mockRestore()
  })

  it('runs the command again when Linear refuses the key it holds', async () => {
    const keyFile = join(home, 'key')
    writeFileSync(keyFile, FAKE_KEY)
    saveCommand(`cat '${keyFile}'`)
    const [entry] = await getClients()
    expect(entry).toBeDefined()

    // The secret was rotated: the old key is refused, the command now prints the new one.
    writeFileSync(keyFile, ROTATED_KEY)
    seenKeys.length = 0
    const stale = {
      ...entry!.credential,
      apiKey: 'lin_api_revokedrevokedrevoked0000'
    }
    const { createLinearClient } = await import('../../linear/requests/linear-sdk')
    expect((await createLinearClient(stale).viewer).displayName).toBe('Pat Example')
    expect(seenKeys[0]).toBe('lin_api_revokedrevokedrevoked0000')
    expect(seenKeys.at(-1)).toBe(ROTATED_KEY)
    expect(seenKeys).not.toContain(FAKE_KEY)
  })

  it('exchanges OAuth client credentials for an app token and sends it as Bearer', async () => {
    // As a secrets manager prints it: JSON over several lines, with spaces.
    const secretFile = join(home, 'secret.json')
    writeFileSync(
      secretFile,
      `{\n  "client_id": "${CLIENT_ID}",\n  "client_secret": "${CLIENT_SECRET}",\n  "scope": "${APP_SCOPE}"\n}\n`
    )
    saveCommand(`cat '${secretFile}'`)
    const files = filesUnder(home)

    const status = await getStatus()
    expect(status.connected).toBe(true)
    expect(status.viewer).toMatchObject({
      id: LINEAR_TOKEN_COMMAND_WORKSPACE_ID,
      displayName: 'Example Helper App'
    })
    expect(linearTokenCommandConnectorDetail(status)).toBe(
      'Connected via command as Example Helper App (Example Org).'
    )
    expect(exchanges).toEqual([{ scope: APP_SCOPE, grantType: 'client_credentials' }])

    const [entry] = await getClients()
    expect(entry?.credential).toHaveProperty('accessToken')
    expect(entry?.credential).not.toHaveProperty('apiKey')
    expect((await entry!.client.viewer).displayName).toBe('Example Helper App')
    expect(seenKeys.length).toBeGreaterThan(0)
    const [token] = issuedTokens
    expect(new Set(seenKeys)).toEqual(new Set([`Bearer ${token}`]))
    // The held token is reused, not exchanged per call.
    expect(exchanges).toHaveLength(1)

    for (const file of filesUnder(home).filter((path) => !files.includes(path))) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toContain(CLIENT_SECRET)
      expect(text).not.toContain(token)
    }
  })

  it('sends a bare access token as Bearer', async () => {
    saveCommand(`printf '%s\\n' ${FAKE_ACCESS_TOKEN}`)

    const [entry] = await getClients()
    expect(entry?.credential).toMatchObject({ accessToken: FAKE_ACCESS_TOKEN })
    expect((await entry!.client.viewer).displayName).toBe('Pat Example')
    expect(new Set(seenKeys)).toEqual(new Set([`Bearer ${FAKE_ACCESS_TOKEN}`]))
    expect(exchanges).toEqual([])
  })

  it('renews the app token once when Linear refuses it', async () => {
    saveCommand(
      `printf '%s' '{"client_id":"${CLIENT_ID}","client_secret":"${CLIENT_SECRET}","scope":"${APP_SCOPE}"}'`
    )
    const [entry] = await getClients()
    expect(entry).toBeDefined()
    const [first] = issuedTokens

    // Linear stops taking the held token (revoked): the next call renews it and is retried.
    issuedTokens.delete(first!)
    seenKeys.length = 0
    expect((await entry!.client.viewer).displayName).toBe('Example Helper App')
    expect(exchanges).toHaveLength(2)
    const [second] = issuedTokens
    expect(second).not.toBe(first)
    // The refused call, the renewed token checked with Linear, then the call retried with it.
    expect(seenKeys[0]).toBe(`Bearer ${first}`)
    expect(new Set(seenKeys.slice(1))).toEqual(new Set([`Bearer ${second}`]))
  })

  it('renews the app token before it expires', async () => {
    tokenExpiresIn = 3600
    saveCommand(
      `printf '%s' '{"client_id":"${CLIENT_ID}","client_secret":"${CLIENT_SECRET}","scope":"${APP_SCOPE}"}'`
    )
    vi.useFakeTimers({ toFake: ['Date'] })
    expect(await linearTokenCommandConnection()).not.toBeNull()
    expect(exchanges).toHaveLength(1)

    // Past the key refresh and into the second half of the token's life: the command is read
    // again in the background and the token renewed while the old one still works.
    vi.setSystemTime(Date.now() + 40 * 60_000)
    await linearTokenCommandConnection()
    await vi.waitFor(() => expect(exchanges).toHaveLength(2))
    const [, second] = issuedTokens
    await vi.waitFor(async () =>
      expect((await linearTokenCommandConnection())?.auth).toEqual({
        accessToken: second
      })
    )
  })

  it('is not connected when Linear refuses the client credentials, and says so without values', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    saveCommand(
      `printf '%s' '{"client_id":"${CLIENT_ID}","client_secret":"wrongsecretwrongsecret0006"}'`
    )
    expect((await getStatus()).connected).toBe(false)
    expect(exchanges).toEqual([{ scope: 'read,write', grantType: 'client_credentials' }])
    const warned = warn.mock.calls.flat().join(' ')
    expect(warned).toContain('Linear refused the client credentials (HTTP 401, invalid_client)')
    expect(warned).not.toContain(CLIENT_ID)
    expect(warned).not.toContain('wrongsecretwrongsecret0006')
    expect(seenKeys).toEqual([])
    warn.mockRestore()
  })
})
