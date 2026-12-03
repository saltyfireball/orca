// Linear from a token command (BAD-1387): the saved setting, the real command run in a shell, and the
// real Linear client against a local stub server. The key is a made-up value that only the stub knows.
import { createServer, type Server } from 'node:http'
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
  LINEAR_TOKEN_COMMAND_WORKSPACE_ID
} from './linear-token-command-source'

const FAKE_KEY = 'lin_api_fakefakefakefakefakefake0001'
const ROTATED_KEY = 'lin_api_fakefakefakefakefakefake0002'

let home: string
let server: Server
let stubUrl: string
const seenKeys: string[] = []
const realFetch = globalThis.fetch

function graphqlAnswer(query: string): unknown {
  if (query.includes('organization')) {
    return {
      organization: { id: 'org-1', name: 'Example Org', urlKey: 'example', projectStatuses: [] }
    }
  }
  return { viewer: { id: 'user-1', displayName: 'Pat Example', email: 'pat@example.test' } }
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const key = String(request.headers.authorization ?? '')
      seenKeys.push(key)
      response.setHeader('content-type', 'application/json')
      if (key !== FAKE_KEY && key !== ROTATED_KEY) {
        response.statusCode = 401
        response.end(
          JSON.stringify({
            errors: [
              { message: 'Authentication required', extensions: { type: 'authentication error' } }
            ]
          })
        )
        return
      }
      const query = String((JSON.parse(body) as { query?: string }).query ?? '')
      response.end(JSON.stringify({ data: graphqlAnswer(query) }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  stubUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/graphql`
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
    return realFetch(stubUrl, init)
  })
  seenKeys.length = 0
  forgetLinearTokenCommandKey()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(home, { recursive: true, force: true })
})

function saveCommand(command: string | undefined): void {
  installForkLinearTokenCommandSource(() => ({ forkLinearTokenCommand: command }))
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
    const stale = { ...entry!.credential, apiKey: 'lin_api_revokedrevokedrevoked0000' }
    const { createLinearClient } = await import('../../linear/requests/linear-sdk')
    expect((await createLinearClient(stale).viewer).displayName).toBe('Pat Example')
    expect(seenKeys[0]).toBe('lin_api_revokedrevokedrevoked0000')
    expect(seenKeys.at(-1)).toBe(ROTATED_KEY)
    expect(seenKeys).not.toContain(FAKE_KEY)
  })
})
