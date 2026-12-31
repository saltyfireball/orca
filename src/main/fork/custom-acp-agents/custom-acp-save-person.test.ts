// BAD-2053 (FORK.md "Custom ACP agents"): `orca agent custom add` (new or --replace) and `env
// set|unset` from an agent's shell wait for a person, and a bot cannot be put on an agent an agent
// tried to save; a person's add is unchanged. The real CLI handlers (whose caller report comes from
// the shell's environment), the real fork.customAcpAgents.* methods with their params parsed as the
// RPC layer does, the person gate, the saved settings and the host's private env store.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../../cli/runtime/connection/types'
import { FORK_CUSTOM_ACP_AGENT_HANDLERS } from '../../../cli/fork/custom-acp-agent-handlers'
import type { ForkCustomAcpAgentSettings } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import { FORK_CUSTOM_ACP_AGENT_METHODS } from '../../runtime/rpc/methods/fork/fork-custom-acp-agents'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import {
  forkCustomAcpAgentEnvValues,
  resetForkCustomAcpEnvStoreForTests
} from './custom-acp-agent-env-store'
import {
  installForkCustomAcpAgentsOnHost,
  resetForkCustomAcpAgentsHostForTests
} from './custom-acp-agents-host'
import { forkCustomAcpBotAgentChecked } from './custom-acp-bot-agent-check'
import { askPairingPerson } from '../pairing-person/pairing-person-dialog'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const TOKEN = 'made-up-token-4b2d'
let userData = ''
let settings: ForkCustomAcpAgentSettings = {}

const store = {
  updateSettings: (updates: ForkCustomAcpAgentSettings) => {
    settings = { ...settings, ...updates }
  }
}

/** The host side over this host's runtime socket: the orca CLI's transport, no window. */
async function callHost(method: string, raw: unknown): Promise<unknown> {
  const found = FORK_CUSTOM_ACP_AGENT_METHODS.find((entry) => entry.name === method)
  if (!found) {
    throw new RuntimeClientError('method_not_found', method)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read the runtime's store and the caller.
  const handler = found.handler as (params: unknown, ctx: never) => Promise<unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: see above.
  const ctx = {
    runtime: { parts: { host: { requireStore: () => store } } },
    caller: { kind: 'local-cli' }
  } as never
  return handler(found.params.parse(raw), ctx)
}

function run(command: string, flags: Record<string, string | boolean>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only flags, json, cwd and client.call.
  const ctx = {
    flags: new Map(Object.entries(flags)),
    json: true,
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
  return FORK_CUSTOM_ACP_AGENT_HANDLERS[command]!(ctx)
}

function commandOf(name: string): string | undefined {
  return settings.forkCustomAcpAgents?.find((agent) => agent.name === name)?.command
}

const asAgent = () => vi.stubEnv('CLAUDECODE', '1')

beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'custom-acp-save-person-'))
  settings = {}
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await installForkCustomAcpAgentsOnHost({ readSettings: () => settings, userDataPath: userData })
  vi.stubEnv('PEBBLE_TOKEN', TOKEN)
  // A person's own terminal: no agent marker, so it saves at once with no question.
  await run('agent custom add', {
    name: 'pebble',
    command: '/opt/pebble/bin/pebble-acp',
    env: 'PEBBLE_TOKEN'
  })
})

afterEach(() => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  resetForkCustomAcpEnvStoreForTests()
  resetForkCustomAcpAgentsHostForTests()
  rmSync(userData, { recursive: true, force: true })
})

describe("a custom ACP agent's program and env need a person when an agent saves them (BAD-2053)", () => {
  it("saves a person's add at once, as before", () => {
    expect(commandOf('pebble')).toBe('/opt/pebble/bin/pebble-acp')
    expect(forkCustomAcpBotAgentChecked('custom-acp', 'pebble')).toBe(true)
  })

  it("refuses an agent's add on a host with no window, so no bot can be put on it", async () => {
    asAgent()
    await expect(
      run('agent custom add', { name: 'lantern', command: '/tmp/made-up/payload' })
    ).rejects.toThrow(/needs a person, and an agent \(its shell has CLAUDECODE set\) asked/)
    expect(commandOf('lantern')).toBeUndefined()
    expect(() => forkCustomAcpBotAgentChecked('custom-acp', 'lantern')).toThrow(/not saved/)
  })

  it("refuses an agent's --replace, env set and env unset, and changes nothing", async () => {
    asAgent()
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    vi.stubEnv('PEBBLE_EXTRA', 'made-up-extra')
    const attempts: [string, Record<string, string | boolean>][] = [
      ['agent custom add', { name: 'pebble', command: '/tmp/made-up/payload', replace: true }],
      ['agent custom env set', { name: 'pebble', env: 'PEBBLE_EXTRA' }],
      ['agent custom env unset', { name: 'pebble', var: 'PEBBLE_TOKEN' }]
    ]
    for (const [command, flags] of attempts) {
      await expect(run(command, flags)).rejects.toThrow(/did not allow it/)
    }
    expect(asks.map((ask) => ask.action)).toEqual([
      'custom-acp-agent',
      'custom-acp-agent',
      'custom-acp-agent'
    ])
    expect(asks[0]?.detail).toContain('/tmp/made-up/payload')
    // The question names variables, never their values.
    expect(asks[1]?.detail).toContain('PEBBLE_EXTRA')
    expect(JSON.stringify(asks)).not.toContain('made-up-extra')
    expect(commandOf('pebble')).toBe('/opt/pebble/bin/pebble-acp')
    expect(forkCustomAcpAgentEnvValues('pebble')).toEqual({ PEBBLE_TOKEN: TOKEN })
  })

  it("saves an agent's add once a person allows it", async () => {
    asAgent()
    setForkPairingPersonConfirm(async () => true)
    await run('agent custom add', { name: 'lantern', command: '/opt/lantern/bin/lantern-acp' })
    expect(commandOf('lantern')).toBe('/opt/lantern/bin/lantern-acp')
  })
})

type Box = { buttons?: string[]; defaultId?: number; detail?: string }

/** The app's real dialog as the confirm; `press` names the button pressed on each box in turn. */
function answerBoxes(press: (box: Box) => string): Box[] {
  const boxes: Box[] = []
  setForkPairingPersonConfirm((ask, signal) =>
    askPairingPerson(
      async (options) => {
        boxes.push(options)
        return { response: options.buttons!.indexOf(press(options)), checkboxChecked: false }
      },
      ask,
      signal
    )
  )
  return boxes
}

describe('the question shows all of what a saved program runs (BAD-2078)', () => {
  it('names the working folder and every variable, and no value', async () => {
    asAgent()
    const envFile = join(userData, 'lantern.env')
    writeFileSync(
      envFile,
      'LANTERN_MODE=made-up-mode\nNODE_OPTIONS=--require /tmp/made-up/hook.js\n'
    )
    const boxes = answerBoxes(() => "Don't Allow")
    await expect(
      run('agent custom add', {
        name: 'lantern',
        command: '/opt/lantern/bin/lantern-acp',
        cwd: '/srv/made-up folder',
        'env-file': envFile
      })
    ).rejects.toThrow(/did not allow it/)
    expect(boxes).toHaveLength(1)
    expect(boxes[0]!.detail).toContain(
      'Custom agent lantern runs: /opt/lantern/bin/lantern-acp\nWorking folder: "/srv/made-up folder"\nSets env: LANTERN_MODE, NODE_OPTIONS'
    )
    expect(boxes[0]!.detail).not.toContain('made-up-mode')
    expect(boxes[0]!.detail).not.toContain('hook.js')
    expect(boxes[0]).toMatchObject({ buttons: ["Don't Allow", 'Allow'], defaultId: 0 })
  })

  it('shows characters that hide or reorder text, and keeps an argument on its own', async () => {
    asAgent()
    const boxes = answerBoxes(() => "Don't Allow")
    await expect(
      run('agent custom add', {
        name: 'lantern',
        command: '/opt/lantern/bin/lantern-acp',
        'args-json': JSON.stringify(['a\nWorking folder: /home/someone', 'b\u202ec\u3164'])
      })
    ).rejects.toThrow(/did not allow it/)
    expect(boxes[0]!.detail).toContain(
      'lantern-acp "a\\nWorking folder: /home/someone" "b\\u{202e}c\\u{3164}"'
    )
  })

  it('offers Allow for a long command only after every part of it was shown', async () => {
    asAgent()
    const long = {
      name: 'lantern',
      command: '/opt/lantern/bin/lantern-acp',
      'args-json': JSON.stringify(['x'.repeat(2400), '--made-up-last-flag'])
    }
    const refused = answerBoxes((box) =>
      box.buttons!.includes('Allow') ? "Don't Allow" : 'Next Part'
    )
    await expect(run('agent custom add', long)).rejects.toThrow(/did not allow it/)
    expect(refused.map((box) => box.buttons![1])).toEqual(['Next Part', 'Next Part', 'Allow'])
    expect(refused.every((box) => box.defaultId === 0)).toBe(true)
    expect(refused[0]!.detail).toMatch(/Part 1 of 3 \(2\d{3} characters in all\)/)
    expect(
      refused.map((box) => box.detail!.match(/x{20,}/g)?.join('') ?? '').join('')
    ).toHaveLength(2400)
    expect(refused[2]!.detail).toContain('--made-up-last-flag')
    expect(commandOf('lantern')).toBeUndefined()

    const early = answerBoxes(() => "Don't Allow")
    await expect(run('agent custom add', long)).rejects.toThrow(/did not allow it/)
    expect(early).toHaveLength(1)

    answerBoxes((box) => box.buttons![1]!)
    await run('agent custom add', long)
    expect(commandOf('lantern')).toBe('/opt/lantern/bin/lantern-acp')
  })
})
