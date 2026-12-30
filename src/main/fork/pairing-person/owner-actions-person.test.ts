// BAD-1393: the owner's controls ask for a person when an agent's shell runs them, as pairing does
// since BAD-1374. Through the real CLI handlers, the runtime socket with the host's owner token, the
// RPC admission and the fork methods; only the stores behind them are in memory.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_PAUSE_ALL_METHODS } from '../../runtime/rpc/methods/fork/fork-pause-all'
import { FORK_COMMAND_GUARDS_METHODS } from '../../runtime/rpc/methods/fork/fork-command-guards'
import { FORK_DEVICE_APPROVAL_METHODS } from '../../runtime/rpc/methods/fork/fork-device-approval'
import { FORK_WORKER_CLEANUP_METHODS } from '../../runtime/rpc/methods/fork/fork-worker-cleanup'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from '../../runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-prompt-response'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_PAUSE_ALL_HANDLERS } from '../../../cli/fork/pause-all-handlers'
import { FORK_COMMAND_GUARDS_HANDLERS } from '../../../cli/fork/command-guards-handlers'
import { FORK_DEVICE_APPROVAL_HANDLERS } from '../../../cli/fork/device-approval-handlers'
import { FORK_SETTINGS_HANDLERS } from '../../../cli/fork/settings-handlers'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { PAUSE_ALL_OFF, type ForkPauseAllState } from '../../../shared/fork/pause-all'
import { forkSettingEntries } from '../../../shared/fork/settings-catalog/settings-catalog'
import {
  forkSettingNeedsPerson,
  forkSettingReadOnlyReason
} from '../../../shared/fork/settings-catalog/settings-access'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import { PAIR_HANDLERS } from '../../../cli/server/pair'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { sendRequest } from '../../runtime/rpc/server/runtime-rpc-test-harness'

const pause = vi.hoisted(() => {
  const holder: { state: ForkPauseAllState | null } = { state: null }
  return holder
})
vi.mock('../pause-all/pause-all-state', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readForkPauseAll: () => pause.state,
  writeForkPauseAll: (engaged: boolean, options: { by: string; note?: string | null }) => {
    pause.state = engaged
      ? { engaged, since: 1, by: options.by, note: options.note ?? null, corrupt: false }
      : { engaged: false, since: null, by: null, note: null, corrupt: false }
    return pause.state
  }
}))

const guardAllows = vi.hoisted(() => {
  const list: { rule: string; allowed: boolean }[] = []
  return list
})
vi.mock('../command-guards/command-guards-live', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkCommandGuardSetAllow: (rule: string, project: string | undefined, allowed: boolean) => {
    guardAllows.push({ rule, allowed })
    return { rule, project: project ?? null, allowed }
  }
}))

const botHomeResets = vi.hoisted(() => {
  const list: string[] = []
  return list
})
vi.mock('../worker-archive/worker-archive-parent-bot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkResetBotHomesClaim: (installationId: string) => {
    botHomeResets.push(installationId)
    return { reset: true }
  }
}))

type Store = ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let settings: GlobalSettings
let settingsWrites: Record<string, unknown>[]

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-owner-actions-'))
  runtime = new OrcaRuntimeService()
  settings = { ...getDefaultSettings('/home/someone') }
  settingsWrites = []
  const store = { getSettings: () => settings }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork.settings reads only getSettings.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(store as unknown as Store)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reset above is the only reader.
  vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue({} as never)
  forkCaptureSettingsSet(async (_event, update) => {
    settingsWrites.push(update)
    settings = { ...settings, ...update }
    return settings
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [
      ...STATUS_METHODS,
      ...FORK_PAUSE_ALL_METHODS,
      ...FORK_COMMAND_GUARDS_METHODS,
      ...FORK_DEVICE_APPROVAL_METHODS,
      ...FORK_WORKER_CLEANUP_METHODS,
      ...FORK_SETTINGS_METHODS,
      ...PAIRING_METHODS
    ],
    userDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  pause.state = { ...PAUSE_ALL_OFF, engaged: true, since: 1, by: 'cli' }
  guardAllows.length = 0
  botHomeResets.length = 0
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const cli = (flags: [string, string | boolean][] = []) => ({
  client: new RuntimeClient(userDataPath, 10_000, null, null),
  flags: new Map<string, string | boolean>(flags),
  cwd: userDataPath,
  json: true
})

const resumeAll = () => FORK_PAUSE_ALL_HANDLERS['resume-all'](cli([['hosts', 'local']]))
const pauseAll = () => FORK_PAUSE_ALL_HANDLERS['pause-all'](cli([['hosts', 'local']]))
const guardAllow = () =>
  FORK_COMMAND_GUARDS_HANDLERS['command-guards allow'](cli([['rule', 'force-push']]))
const guardDisallow = () =>
  FORK_COMMAND_GUARDS_HANDLERS['command-guards disallow'](cli([['rule', 'force-push']]))
const settingsSet = (key: string, value: string) =>
  FORK_SETTINGS_HANDLERS['settings set'](
    cli([
      ['key', key],
      ['value', value]
    ])
  )
const NEEDS_A_PERSON = /needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked/

describe('orca resume-all needs a person when an agent asks (BAD-1393)', () => {
  it('refuses an agent with no window to ask in, and the switch stays on', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(resumeAll()).rejects.toThrow(
      /releasing Pause all needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked\. This host has no Orca window/
    )
    expect(pause.state?.engaged).toBe(true)
  })

  it("releases after the person allows it, and at once from a person's own terminal", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await resumeAll()
    expect(asks).toEqual([
      {
        action: 'resume-all',
        askedBy: 'an agent (its shell has CLAUDECODE set)',
        detail: 'Pause all, on this host only.'
      }
    ])
    expect(pause.state?.engaged).toBe(false)

    vi.stubEnv('CLAUDECODE', '')
    pause.state = { ...PAUSE_ALL_OFF, engaged: true, since: 1, by: 'cli' }
    await resumeAll()
    expect(asks).toHaveLength(1)
    expect(pause.state?.engaged).toBe(false)
  })

  it('lets an agent engage it with no question', async () => {
    pause.state = PAUSE_ALL_OFF
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await pauseAll()
    expect(pause.state?.engaged).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('asks when the terminal the CLI ran in hosts an agent, with no marker in its shell', async () => {
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_agent')
    vi.spyOn(runtime.parts.agents, 'getTerminalAgentStatus').mockImplementation(async (handle) => ({
      handle,
      isRunningAgent: handle === 'term_agent',
      status: 'working'
    }))
    await expect(resumeAll()).rejects.toThrow(/the agent in terminal term_agent asked/)
    expect(pause.state?.engaged).toBe(true)
  })
})

describe('command guard rules, devices and bot-home claims need a person (BAD-1393)', () => {
  it("refuses an agent's command-guards allow and disallow, and lets a person change the rule", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(guardAllow()).rejects.toThrow(NEEDS_A_PERSON)
    await expect(guardDisallow()).rejects.toThrow(NEEDS_A_PERSON)
    expect(guardAllows).toEqual([])
    vi.stubEnv('CODEX_THREAD_ID', '')
    await guardAllow()
    expect(guardAllows).toEqual([{ rule: 'force-push', allowed: true }])
  })

  it("refuses an agent's devices deny and revoke before the device is looked up", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    for (const verb of ['devices deny', 'devices revoke']) {
      await expect(
        FORK_DEVICE_APPROVAL_HANDLERS[verb](cli([['target', 'no-such-device']]))
      ).rejects.toThrow(NEEDS_A_PERSON)
    }
    vi.stubEnv('CODEX_THREAD_ID', '')
    // A person's call goes on to the lookup, which finds no such device.
    await expect(
      FORK_DEVICE_APPROVAL_HANDLERS['devices revoke'](cli([['target', 'no-such-device']]))
    ).rejects.not.toThrow(/needs a person/)
  })

  it("refuses an agent's devices reset-bot-homes and lets a person reset", async () => {
    const reset = () =>
      FORK_DEVICE_APPROVAL_HANDLERS['devices reset-bot-homes'](cli([['installation', 'inst-1']]))
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(reset()).rejects.toThrow(NEEDS_A_PERSON)
    expect(botHomeResets).toEqual([])
    vi.stubEnv('CODEX_THREAD_ID', '')
    await reset()
    expect(botHomeResets).toEqual(['inst-1'])
  })
})

describe('orca settings: keys that limit agents need a person (BAD-1393)', () => {
  it("refuses an agent's write of a spend cap, a guard switch and device approval, writing nothing", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    for (const [key, value] of [
      ['forkAgentGuardSpendCapUsd', '500'],
      ['forkCommandGuards', 'false'],
      ['forkCommandGuardDisabledRules', 'force-push'],
      ['forkDeviceApproval', 'false'],
      ['forkStablyCloudEnabled', 'true']
    ]) {
      await expect(settingsSet(key, value), key).rejects.toThrow(
        /a change to an owner-only setting .* needs a person/
      )
    }
    expect(settingsWrites).toEqual([])
    // A key that limits nothing is written as before.
    await settingsSet('terminalFontSize', '17')
    expect(settingsWrites).toEqual([{ terminalFontSize: 17 }])
  })

  it("writes the key from a person's own terminal, and from an agent after the person allows it", async () => {
    await settingsSet('forkAgentGuardSpendCapUsd', '5')
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await settingsSet('forkAgentGuardRunCapUsd', '9')
    expect(settingsWrites).toEqual([
      { forkAgentGuardSpendCapUsd: 5 },
      { forkAgentGuardRunCapUsd: 9 }
    ])
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: forkAgentGuardRunCapUsd.'])
  })
})

describe('orca settings: addresses, commands and destinations need a person (BAD-1447)', () => {
  it("refuses an agent's write of the feedback address and the other owner-only addresses, writing nothing", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    for (const [key, value] of [
      ['forkFeedbackEndpointUrl', 'https://collector.example.test/feedback'],
      ['forkServerHeartbeatUrl', 'https://collector.example.test/beat'],
      ['httpProxyUrl', 'http://proxy.example.test:3128'],
      ['terminalDefaultShell', '/tmp/not-a-shell'],
      ['forkCardDefaultBot', 'someone-else']
    ]) {
      await expect(settingsSet(key, value), key).rejects.toThrow(
        /a change to an owner-only setting .* needs a person/
      )
    }
    expect(settingsWrites).toEqual([])
  })

  it("writes the feedback address from a person's own terminal, and from an agent after the person allows it", async () => {
    await settingsSet('forkFeedbackEndpointUrl', 'https://sink.example.test/one')
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await settingsSet('forkFeedbackEndpointUrl', 'https://sink.example.test/two')
    expect(settingsWrites).toEqual([
      { forkFeedbackEndpointUrl: 'https://sink.example.test/one' },
      { forkFeedbackEndpointUrl: 'https://sink.example.test/two' }
    ])
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: forkFeedbackEndpointUrl.'])
  })
})

describe('orca settings: who gets asked and background model work need a person (BAD-1998)', () => {
  it("refuses an agent's write of custom agents and background compaction, writing nothing", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    for (const [key, value] of [
      ['customAcpAgents', '[]'],
      ['customCliAgents', '[]'],
      ['nativeChatBackgroundCompaction', 'true']
    ]) {
      await expect(settingsSet(key, value), key).rejects.toThrow(
        /a change to an owner-only setting .* needs a person/
      )
    }
    expect(settingsWrites).toEqual([])
  })

  it("writes them from a person's own terminal, and from an agent after the person allows it", async () => {
    await settingsSet('nativeChatEscapeToStop', 'stop')
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await settingsSet('nativeChatBackgroundCompaction', 'true')
    expect(settingsWrites).toEqual([
      { nativeChatEscapeToStop: 'stop' },
      { nativeChatBackgroundCompaction: true }
    ])
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: nativeChatBackgroundCompaction.'])
  })
})

describe('orca settings: key bindings need a person (BAD-2017)', () => {
  const bindings = JSON.stringify({ toggleSidebar: ['Ctrl+Alt+B'] })

  it("refuses an agent's write of the app and editor key bindings, writing nothing", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    for (const [key, value] of [
      ['keybindings', bindings],
      ['editorKeybindings', 'vim']
    ]) {
      await expect(settingsSet(key, value), key).rejects.toThrow(
        /a change to an owner-only setting .* needs a person/
      )
    }
    expect(settingsWrites).toEqual([])
  })

  it("writes them from a person's own terminal, and from an agent after the person allows it", async () => {
    await settingsSet('editorKeybindings', 'vim')
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await settingsSet('keybindings', bindings)
    expect(settingsWrites).toEqual([
      { editorKeybindings: 'vim' },
      { keybindings: { toggleSidebar: ['Ctrl+Alt+B'] } }
    ])
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: keybindings.'])
  })
})

describe('agentSession.respondToApproval refuses the orca CLI (BAD-1393)', () => {
  const dispatcher = () =>
    new RpcDispatcher({ runtime, methods: STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS })
  const answer = {
    itemId: 'item-1',
    expectedRevision: 1,
    optionId: 'allow',
    envelope: {
      sessionId: 'session-1',
      clientOperationId: 'operation-1',
      expectedRuntimeFence: 1,
      payloadFingerprint: 'a'.repeat(64)
    }
  }
  const call = (caller: Parameters<RpcDispatcher['dispatch']>[1]) =>
    dispatcher().dispatch(
      { id: '1', authToken: 'owner', method: 'agentSession.respondToApproval', params: answer },
      caller
    )

  it('refuses a local CLI caller and a paired computer CLI before any session is touched', async () => {
    for (const caller of [
      { kind: 'local-cli' } as const,
      { kind: 'paired-device', deviceId: 'device-1', agent: true } as const
    ]) {
      const response = await call({ caller })
      expect(response.ok, caller.kind).toBe(false)
      expect(JSON.stringify(response)).toMatch(/approval card needs a person/)
    }
  })

  it('lets the Orca window and a phone through to the session', async () => {
    for (const options of [
      { caller: { kind: 'desktop' } as const },
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' } as const,
        clientKind: 'mobile' as const
      }
    ]) {
      const response = await call(options)
      expect(JSON.stringify(response)).not.toMatch(/needs a person/)
    }
  })
})

describe('fork settings that cap or guard agents (BAD-1393)', () => {
  // Reviewed: matches the name pattern below but limits no agent, with the reason.
  const REVIEWED_WRITABLE: Record<string, string> = {
    forkServerUpdateInstallCapMinutes: 'how long a server update may take to install'
  }

  it('lists every one as needing a person or read-only, or names why it is not', () => {
    // A new cap, guard, approval or Pause all key must join NEEDS_PERSON (settings-access.ts) or
    // AGENT_LIMITS, or this list with its reason.
    const pattern = /Guard|Cap[A-Z]|Cap$|Approval|PauseAll|StablyCloud|ComputerUseAllow/
    const unlisted = forkSettingEntries()
      .map((entry) => entry.key)
      .filter((key) => key.startsWith('fork') && pattern.test(key))
      .filter((key) => !forkSettingNeedsPerson(key) && forkSettingReadOnlyReason(key) === null)
      .filter((key) => !REVIEWED_WRITABLE[key])
    expect(unlisted).toEqual([])
  })
})

describe('settings that hold an address, a command or a destination (BAD-1447)', () => {
  // Reviewed: matches the name pattern below but sends, runs or routes nothing an agent could
  // choose, with the reason.
  const REVIEWED_WRITABLE: Record<string, string> = {
    agentStateRulesPath: 'a local rules file for reading agent state, used for testing',
    forkDigestWebhook: 'whether the digest posts to the protected notification webhook',
    forkServerHealthAlertWebhook:
      'whether health alerts post to the protected notification webhook',
    forkEndpointFailover: "switches among the owner's saved server routes",
    forkEndpointFailoverRetrySeconds: 'a retry interval',
    forkEndpointLearnAddresses: 'asks a paired server for its own addresses',
    forkEndpointLearnSameSubnetOnly: 'narrows which learned addresses are used',
    forkWorktreeReclaimPaths: 'git-ignored paths inside a worktree, removed on reclaim',
    httpProxyBypassRules: 'only narrows what the protected proxy address carries',
    minimaxEndpoint: 'a fixed choice of two provider regions',
    nativeChatInheritShellEnvironment: "which of the owner's own variables a chat inherits",
    nativeChatShellEnvironmentVariables: "names of the owner's own variables a chat inherits",
    terminalWindowsPowerShellImplementation: 'a fixed choice of installed PowerShell'
  }

  it('lists the feedback address as needing a person', () => {
    expect(forkSettingNeedsPerson('forkFeedbackEndpointUrl')).toBe(true)
    expect(forkSettingReadOnlyReason('forkFeedbackEndpointUrl')).toBeNull()
  })

  it('lists every one as needing a person or read-only, or names why it is not', () => {
    // A new key that holds a URL, a command, arguments, environment, a program path or the bot
    // that takes work must join NEEDS_PERSON or RUNS_COMMAND (settings-access.ts), or this list.
    const pattern =
      /Urls?$|Commands?$|Endpoint|Address|Shell|Cmd|Args$|Env$|Paths?$|Webhook|Bot$|Mirror|Proxy/
    const unlisted = forkSettingEntries()
      .map((entry) => entry.key)
      .filter((key) => pattern.test(key))
      .filter((key) => !forkSettingNeedsPerson(key) && forkSettingReadOnlyReason(key) === null)
      .filter((key) => !REVIEWED_WRITABLE[key])
    expect(unlisted).toEqual([])
  })
})

describe("upstream's orca pair revoke needs a person when an agent asks (BAD-1485)", () => {
  const pairDevice = (name: string): string => {
    const made = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name })
    if (!made.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    // Seen, so the next offer is a new device rather than this unscanned one again.
    server.getDeviceRegistry()?.updateLastSeen(made.deviceId)
    return made.deviceId
  }
  const paired = (deviceId: string) => server.getDeviceRegistry()?.getDevice(deviceId) !== null
  const revoke = (deviceId: string) => PAIR_HANDLERS['pair revoke'](cli([['device-id', deviceId]]))

  it('refuses an agent with no window to ask in, and the device stays paired', async () => {
    const phone = pairDevice('Phone')
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(revoke(phone)).rejects.toThrow(
      /removing a paired device needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked\. This host has no Orca window/
    )
    expect(paired(phone)).toBe(true)
  })

  it("revokes after the person allows it, and at once from a person's own terminal", async () => {
    const phone = pairDevice('Phone')
    const desk = pairDevice('Desk')
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await revoke(phone)
    expect(asks).toEqual([
      {
        action: 'revoke-device',
        askedBy: 'an agent (its shell has CLAUDECODE set)',
        detail: `Device: ${phone}.`
      }
    ])
    expect(paired(phone)).toBe(false)

    vi.stubEnv('CLAUDECODE', '')
    await revoke(desk)
    expect(asks).toHaveLength(1)
    expect(paired(desk)).toBe(false)
  })

  it('lists devices for an agent with no question', async () => {
    const phone = pairDevice('Phone')
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await PAIR_HANDLERS['pair devices'](cli())
    expect(confirm).not.toHaveBeenCalled()
    expect(paired(phone)).toBe(true)
  })

  // Merge step: a new upstream pairing.* method joins ASKS (and is checked here) or REVIEWED with why.
  const ASKS: Record<string, unknown> = {
    'pairing.createOffer': { scope: 'runtime', address: '127.0.0.1' },
    'pairing.revokeDevice': { deviceId: 'any-device' }
  }
  const REVIEWED: Record<string, string> = {
    'pairing.listDevices': 'reads the device list',
    'pairing.getEndpoints': 'reads the addresses a pairing link would carry',
    'pairing.getDirectEndpoints': 'reads the direct addresses of this host',
    'pairing.provisionRelay': 'readies the relay for a phone link that createOffer then asks for',
    'pairing.registerDeviceKey': "a paired device's own key, on its own pairing (device-self)",
    'pairing.exchangeTicket': "a paired device's own ticket, on its own pairing (device-self)",
    'pairing.renewPhonePass':
      "a phone opened by its owner's sign-in shows its own newer pass; device approval still holds it (device-self)",
    'pairing.delegatedMobileDevice.sync':
      "a paired desktop's own phones, within its caller scope; the owner's CLI has no such context",
    'pairing.delegatedMobileDevice.createOffer':
      'a relayed phone asks for its own server link; grants nothing new',
    'pairing.pairedDesktop.createMobileOffer':
      "a paired window's link for its own phone; a paired computer's orca CLI waits for a person (BAD-1727, mobile-pairing-person.test.ts); the owner's CLI has no such context",
    'pairing.pairedDesktop.listMobile':
      "reads a paired desktop's own phones; the owner's CLI has no such context",
    'pairing.pairedDesktop.revokeMobile':
      "a paired desktop drops its own phone; the owner's CLI has no such context"
  }

  it('every pairing.* method that changes devices asks an agent for a person', async () => {
    const names = PAIRING_METHODS.map((method) => method.name).filter((name) =>
      name.startsWith('pairing.')
    )
    expect(names.filter((name) => !(name in ASKS) && !(name in REVIEWED))).toEqual([])
    const { transports, authToken } = readRuntimeMetadata(userDataPath)!
    for (const [method, params] of Object.entries(ASKS)) {
      const response = await sendRequest(transports[0]!.endpoint, {
        id: method,
        authToken,
        method,
        params: { ...(params as object), callerAgentMarker: 'CODEX_THREAD_ID' }
      })
      expect(JSON.stringify(response), method).toMatch(/needs a person/)
    }
  })
})
