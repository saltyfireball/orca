// Linear from a token command (BAD-1387 follow-up): fork.linearTokenCommand.* over the real RPC
// dispatcher on a test runtime with a real settings store. A paired window sets the command on a
// server and reads back how that server reaches Linear; the server's own CLI callers (unstamped) are
// refused, and `orca settings set forkLinearTokenCommand ... --environment` is still refused as
// runs-command. Linear is a local stub server; the key is a made-up value only the stub knows.
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { forkMarkHeadlessSettingsHost } from '../settings-cli/settings-cli-headless'
import { forgetLinearTokenCommandKey } from './linear-token-command-source'
import { createLinearTokenCommandTestServer } from './linear-token-command-host.test-fixture'
import type { ForkLinearTokenCommandStatus } from '../../../shared/fork/linear-token-command-host'
import {
  normalizeCommandPositionals,
  parseArgs,
  validateCommandAndFlags
} from '../../../cli/arguments/args'
import { specPaths } from '../../../cli/discovery/command-spec'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { COMMAND_SPECS } from '../../../cli/specs'
import { FORK_SETTINGS_HANDLERS } from '../../../cli/fork/settings-handlers'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('../../shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({ ...process.env })
}))

const FAKE_KEY = 'lin_api_fakefakefakefakefakefake0003'

let server: Server
let stubUrl: string
const realFetch = globalThis.fetch

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      response.setHeader('content-type', 'application/json')
      if (request.headers.authorization !== FAKE_KEY) {
        response.statusCode = 401
        response.end(JSON.stringify({ errors: [{ message: 'Authentication required' }] }))
        return
      }
      const query = String((JSON.parse(body) as { query?: string }).query ?? '')
      response.end(
        JSON.stringify({
          // Upstream 1.4.304's client reads the organization inside the viewer query.
          data: query.includes('viewer')
            ? {
                viewer: {
                  id: 'user-1',
                  displayName: 'Pat Example',
                  email: 'pat@example.test',
                  organization: { id: 'org-1', name: 'Example Org', urlKey: 'example' }
                }
              }
            : {
                organization: {
                  id: 'org-1',
                  name: 'Example Org',
                  urlKey: 'example',
                  projectStatuses: []
                }
              }
        })
      )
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
  testState.dir = mkdtempSync(join(tmpdir(), 'linear-token-command-host-'))
  vi.stubEnv('HOME', testState.dir)
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    expect(url.startsWith('https://api.linear.app/')).toBe(true)
    return realFetch(stubUrl, init)
  })
  // A server with no desktop app writes its own settings store.
  forkMarkHeadlessSettingsHost(true)
  forgetLinearTokenCommandKey()
})

afterEach(async () => {
  forkMarkHeadlessSettingsHost(false)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

describe('fork.linearTokenCommand on a server', () => {
  it("a paired window sets the command and reads that Linear is connected via it as the key's user", async () => {
    const server = createLinearTokenCommandTestServer()
    const call = server.call
    expect(await call('paired', 'fork.linearTokenCommand.status')).toEqual({
      command: '',
      linear: 'off'
    })

    const status = (await call('paired', 'fork.linearTokenCommand.set', {
      command: `  printf '%s\\n' ${FAKE_KEY}  `
    })) as ForkLinearTokenCommandStatus

    expect(server.savedCommand()).toBe(`printf '%s\\n' ${FAKE_KEY}`)
    expect(status).toEqual({
      command: `printf '%s\\n' ${FAKE_KEY}`,
      linear: 'command',
      viewer: { name: 'Pat Example', organization: 'Example Org' }
    })

    const off = await call('paired', 'fork.linearTokenCommand.set', {
      command: ''
    })
    expect(off).toEqual({ command: '', linear: 'off' })
    expect(server.savedCommand()).toBe('')
  })

  it('reads a command that gives no key as not connected', async () => {
    const { call } = createLinearTokenCommandTestServer()
    const status = await call('paired', 'fork.linearTokenCommand.set', {
      command: 'exit 3'
    })
    expect(status).toEqual({ command: 'exit 3', linear: 'failing' })
  })

  it("refuses the server's own CLI callers and a paired computer's CLI, and writes nothing", async () => {
    const server = createLinearTokenCommandTestServer()
    const call = server.call
    await expect(
      call('local', 'fork.linearTokenCommand.set', { command: 'echo nope' })
    ).rejects.toThrow('not by the `orca` CLI')
    expect(server.savedCommand()).toBe('')
    // Nor the `orca` CLI of a paired computer, which calls with that computer's pairing.
    await expect(
      call('paired-cli', 'fork.linearTokenCommand.set', { command: 'echo nope' })
    ).rejects.toThrow('not by the `orca` CLI')
    expect(server.savedCommand()).toBe('')
    // Reading is open to them, as settings.get is.
    expect(await call('local', 'fork.linearTokenCommand.status')).toEqual({
      command: '',
      linear: 'off'
    })
  })

  it('`orca settings set forkLinearTokenCommand ... --environment` is still refused', async () => {
    const server = createLinearTokenCommandTestServer()
    const call = server.call
    const argv = [
      'settings',
      'set',
      'forkLinearTokenCommand',
      'echo nope',
      '--environment',
      'example-server'
    ]
    const parsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(argv, COMMAND_SPECS.flatMap(specPaths), COMMAND_SPECS)
    )
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    expect(parsed.flags.get('environment')).toBe('example-server')
    // A CLI reaching a server through --environment calls with its computer's pairing.
    const client = {
      call: async (method: string, params: unknown) => ({
        id: '1',
        ok: true,
        result: await call('paired-cli', method, params),
        _meta: { runtimeId: 'test' }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers use only `client.call`.
    const ctx = {
      flags: parsed.flags,
      client,
      cwd: testState.dir,
      json: false
    } as unknown as HandlerContext

    await expect(FORK_SETTINGS_HANDLERS['settings set'](ctx)).rejects.toThrow(
      'forkLinearTokenCommand: read-only: the app runs this command'
    )
    expect(server.savedCommand()).toBe('')
  })
})
