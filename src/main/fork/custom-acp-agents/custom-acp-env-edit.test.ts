// BAD-1252 proof: `orca agent custom env set|unset` through the real CLI handlers, the real
// fork.customAcpAgents.* RPC methods (params parsed as the RPC layer does), the settings they save
// and the host's private env store on disk. Set and unset change only the names they are given,
// and no value ever reaches the printed output.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeCommandPositionals,
  parseArgs,
  REPEATED_FLAG_SEPARATOR,
  validateCommandAndFlags
} from '../../../cli/arguments/args'
import { specPaths } from '../../../cli/discovery/command-spec'
import { COMMAND_SPECS } from '../../../cli/specs'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import { FORK_CUSTOM_ACP_AGENT_HANDLERS } from '../../../cli/fork/custom-acp-agent-handlers'
import type { ForkCustomAcpAgentSettings } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import { FORK_CUSTOM_ACP_AGENT_METHODS } from '../../runtime/rpc/methods/fork/fork-custom-acp-agents'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import {
  forkCustomAcpAgentEnvValues,
  resetForkCustomAcpEnvStoreForTests
} from './custom-acp-agent-env-store'
import {
  FORK_CUSTOM_ACP_DATA_FOLDER,
  installForkCustomAcpAgentsOnHost,
  resetForkCustomAcpAgentsHostForTests
} from './custom-acp-agents-host'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const TOKEN = 'made-up-token-7f1a'
const PYPATH = '/opt/made-up/lib'
const REGION = 'made-up-region-north'
const REGION_2 = 'made-up-region-south'
const FROM_FILE = 'made-up-from-file-9c'

let userData = ''
let settings: ForkCustomAcpAgentSettings = {}
let printed: string[] = []

const store = {
  updateSettings: (updates: ForkCustomAcpAgentSettings) => {
    settings = { ...settings, ...updates }
  }
}

/** The host side: each call goes to the real method with its params parsed. */
async function callHost(method: string, raw: unknown): Promise<unknown> {
  const found = FORK_CUSTOM_ACP_AGENT_METHODS.find((entry) => entry.name === method)
  if (!found) {
    throw new RuntimeClientError('method_not_found', method)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only runtime.parts.host.requireStore().
  const handler = found.handler as (params: unknown, ctx: never) => Promise<unknown>
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see above.
    return await handler(found.params.parse(raw), {
      runtime: { parts: { host: { requireStore: () => store } } }
    } as never)
  } catch (error) {
    throw error instanceof InvalidArgumentError
      ? new RuntimeClientError('invalid_argument', error.message)
      : error
  }
}

function context(flags: Record<string, string | boolean>, json = false): HandlerContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only flags, json, cwd and client.call.
  return {
    flags: new Map(Object.entries(flags)),
    json,
    cwd: userData,
    client: {
      isRemote: false,
      call: async (method: string, params: unknown) => ({
        id: '1',
        ok: true,
        result: await callHost(method, params),
        _meta: { runtimeId: 't' }
      })
    }
  } as unknown as HandlerContext
}

function run(command: string, flags: Record<string, string | boolean>, json = false) {
  return FORK_CUSTOM_ACP_AGENT_HANDLERS[command]!(context(flags, json))
}

/** Argv as the CLI parses it, then the handler the command names. */
async function runArgv(argv: string[]): Promise<void> {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_SPECS.flatMap(specPaths), COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  await run(parsed.commandPath.join(' '), Object.fromEntries(parsed.flags))
}

function storeFile(): { text: string; mode: number } {
  const path = join(userData, FORK_CUSTOM_ACP_DATA_FOLDER, 'env.json')
  return { text: readFileSync(path, 'utf8'), mode: statSync(path).mode & 0o777 }
}

function savedNames(): string[] | undefined {
  return settings.forkCustomAcpAgents?.find((agent) => agent.name === 'pebble')?.env
}

beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'custom-acp-env-edit-'))
  settings = {}
  printed = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(String(line))
  })
  vi.spyOn(console, 'error').mockImplementation((line: string) => {
    printed.push(String(line))
  })
  await installForkCustomAcpAgentsOnHost({ readSettings: () => settings, userDataPath: userData })
  vi.stubEnv('PEBBLE_TOKEN', TOKEN)
  vi.stubEnv('PYTHONPATH', PYPATH)
  await run('agent custom add', {
    name: 'pebble',
    command: '/opt/pebble/bin/pebble-acp',
    env: ['PEBBLE_TOKEN', 'PYTHONPATH'].join(REPEATED_FLAG_SEPARATOR)
  })
  printed = []
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  resetForkCustomAcpEnvStoreForTests()
  resetForkCustomAcpAgentsHostForTests()
  rmSync(userData, { recursive: true, force: true })
})

function output(): string {
  return printed.join('\n')
}

function expectNoValuePrinted(): void {
  for (const value of [TOKEN, PYPATH, REGION, REGION_2, FROM_FILE]) {
    expect(output()).not.toContain(value)
  }
}

describe('orca agent custom env set', () => {
  it('adds a name from the shell and keeps every other stored value', async () => {
    vi.stubEnv('PEBBLE_REGION', REGION)
    await run('agent custom env set', { name: 'pebble', env: 'PEBBLE_REGION' })
    expect(forkCustomAcpAgentEnvValues('pebble')).toEqual({
      PEBBLE_TOKEN: TOKEN,
      PYTHONPATH: PYPATH,
      PEBBLE_REGION: REGION
    })
    expect(savedNames()).toEqual(['PEBBLE_TOKEN', 'PYTHONPATH', 'PEBBLE_REGION'])
    const file = storeFile()
    expect(JSON.parse(file.text).agents.pebble).toEqual({
      PEBBLE_TOKEN: TOKEN,
      PYTHONPATH: PYPATH,
      PEBBLE_REGION: REGION
    })
    if (process.platform !== 'win32') {
      expect(file.mode).toBe(0o600)
    }
    expect(output()).toContain('added: PEBBLE_REGION')
    expect(output()).toContain('env: PEBBLE_TOKEN, PYTHONPATH, PEBBLE_REGION')
    expectNoValuePrinted()
  })

  it('updates a name from a file without touching the others, and --json prints no value', async () => {
    writeFileSync(
      join(userData, 'extra.env'),
      `PEBBLE_TOKEN=${FROM_FILE}\nPEBBLE_REGION=${REGION_2}\n`
    )
    await run('agent custom env set', { name: 'pebble', 'env-file': 'extra.env' }, true)
    expect(forkCustomAcpAgentEnvValues('pebble')).toEqual({
      PEBBLE_TOKEN: FROM_FILE,
      PYTHONPATH: PYPATH,
      PEBBLE_REGION: REGION_2
    })
    expect(JSON.parse(output())).toMatchObject({
      result: { added: ['PEBBLE_REGION'], updated: ['PEBBLE_TOKEN'] }
    })
    expectNoValuePrinted()
  })

  it('refuses a value on argv, an Orca name, no names and an unsaved agent, changing nothing', async () => {
    const before = storeFile().text
    vi.stubEnv('PATH', '/usr/bin')
    vi.stubEnv('ORCA_MADE_UP', 'x')
    for (const [flags, message] of [
      [{ name: 'pebble', env: `PEBBLE_REGION=${REGION}` }, '--env takes a variable name only'],
      [{ name: 'pebble', env: 'PATH' }, 'PATH is set by Orca'],
      [{ name: 'pebble', env: 'ORCA_MADE_UP' }, 'ORCA_MADE_UP is set by Orca'],
      [{ name: 'pebble' }, 'Name at least one variable'],
      [{ name: 'lantern', env: 'PEBBLE_TOKEN' }, 'No custom agent named lantern']
    ] as const) {
      const attempt = run('agent custom env set', flags)
      await expect(attempt).rejects.toThrow(message)
      await expect(attempt).rejects.not.toThrow(REGION)
    }
    // The host refuses a reserved name too, whoever calls it.
    await expect(
      callHost('fork.customAcpAgents.envSet', { name: 'pebble', env: { HOME: '/x' } })
    ).rejects.toThrow('HOME is set by Orca')
    expect(storeFile().text).toBe(before)
    expect(savedNames()).toEqual(['PEBBLE_TOKEN', 'PYTHONPATH'])
  })
})

describe('orca agent custom env unset', () => {
  it('removes only the names it is given, from settings and the store', async () => {
    await run('agent custom env unset', {
      name: 'pebble',
      var: ['PEBBLE_TOKEN', 'PEBBLE_UNKNOWN'].join(REPEATED_FLAG_SEPARATOR)
    })
    expect(forkCustomAcpAgentEnvValues('pebble')).toEqual({ PYTHONPATH: PYPATH })
    expect(savedNames()).toEqual(['PYTHONPATH'])
    expect(JSON.parse(storeFile().text).agents.pebble).toEqual({ PYTHONPATH: PYPATH })
    expect(output()).toContain('Removed from pebble: PEBBLE_TOKEN')
    expect(output()).toContain('not saved on it: PEBBLE_UNKNOWN')
    expectNoValuePrinted()
  })

  it('takes the agent and its names as positionals, as typed', async () => {
    vi.stubEnv('PEBBLE_REGION', REGION)
    await runArgv(['agent', 'custom', 'env', 'set', 'pebble', '--env', 'PEBBLE_REGION'])
    await runArgv(['agent', 'custom', 'env', 'unset', 'pebble', 'PEBBLE_TOKEN', 'PEBBLE_REGION'])
    expect(forkCustomAcpAgentEnvValues('pebble')).toEqual({ PYTHONPATH: PYPATH })
    expect(savedNames()).toEqual(['PYTHONPATH'])
    expectNoValuePrinted()
  })

  it('refuses no names and an unsaved agent', async () => {
    await expect(run('agent custom env unset', { name: 'pebble' })).rejects.toThrow(
      'Name at least one variable to remove'
    )
    await expect(
      run('agent custom env unset', { name: 'lantern', var: 'PEBBLE_TOKEN' })
    ).rejects.toThrow('No custom agent named lantern')
    expect(forkCustomAcpAgentEnvValues('pebble')).toEqual({
      PEBBLE_TOKEN: TOKEN,
      PYTHONPATH: PYPATH
    })
  })
})
