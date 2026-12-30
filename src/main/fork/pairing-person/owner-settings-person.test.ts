// BAD-1483: the settings that switch a gate off, set the spend prices, set agents' permission or
// route cards wait for a person when an agent's shell writes them, as the caps of BAD-1393 do.
// Through the real CLI handlers (set, reset, apply), the runtime socket with the host's owner token,
// the RPC admission and fork.settings.update; a paired computer's CLI (--environment) through the
// dispatcher. Only the settings store behind them is in memory.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { FORK_AGENT_PROFILE_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-profiles'
import { FORK_AGENT_PROFILE_HANDLERS } from '../../../cli/fork/agent-profile-handlers'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_SETTINGS_HANDLERS } from '../../../cli/fork/settings-handlers'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../shared/settings/host-owned-settings'
import {
  assertTeamAllowsBrowserRpc,
  setAgentBrowserUseEnabledResolver
} from '../../browser/browser-team-policy'
import {
  nextAgentCliAutoUpdateDefault,
  resolveAgentCliUpdateMode
} from '../../../shared/updater/agent-cli-update-mode'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

type Store = ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>

/** Each key, the value an agent would write, and a stored value a reset would undo. */
const GATE_PRICE_PERMISSION_KEYS: [string, string, unknown][] = [
  [
    'forkUsagePrices',
    '{"made-up-model":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}',
    { 'made-up-model': { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }
  ],
  ['forkReviewerGate', 'false', false],
  ['forkCompletionContract', 'false', false],
  ['forkGoalLoop', 'false', false],
  ['agentPermissionDefault', 'accept-edits', 'ask'],
  ['agentPermissionOverrides', '{"codex":"full-access"}', { codex: 'full-access' }],
  ['nativeChatPermissionMode', 'accept-edits', 'ask'],
  ['forkCardRoutes', '{"Docs":"made-up-bot"}', { Docs: 'made-up-bot' }]
]

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let settings: GlobalSettings
let settingsWrites: Record<string, unknown>[]

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-owner-settings-'))
  runtime = new OrcaRuntimeService()
  settings = { ...getDefaultSettings('/home/someone') }
  settingsWrites = []
  const store = { getSettings: () => settings }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork.settings reads only getSettings.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(store as unknown as Store)
  forkCaptureSettingsSet(async (_event, update) => {
    settingsWrites.push(update)
    settings = { ...settings, ...update }
    return settings
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...FORK_SETTINGS_METHODS, ...FORK_AGENT_PROFILE_METHODS],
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
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
})

const cli = (flags: [string, string | boolean][]) => ({
  client: new RuntimeClient(userDataPath, 10_000, null, null),
  flags: new Map<string, string | boolean>(flags),
  cwd: userDataPath,
  json: true
})
const set = (key: string, value: string) =>
  FORK_SETTINGS_HANDLERS['settings set'](
    cli([
      ['key', key],
      ['value', value]
    ])
  )
const reset = (key: string) => FORK_SETTINGS_HANDLERS['settings reset'](cli([['key', key]]))
const apply = (key: string, value: string) => {
  const file = join(userDataPath, `${key}.jsonc`)
  writeFileSync(file, `{ "${key}": ${JSON.stringify(JSON.parse(toJson(value)))} }`)
  return FORK_SETTINGS_HANDLERS['settings apply'](cli([['file', file]]))
}
/** `orca settings set` reads plain text as a string; the file needs it quoted. */
const toJson = (value: string) => {
  try {
    JSON.parse(value)
    return value
  } catch {
    return JSON.stringify(value)
  }
}
const NEEDS_A_PERSON = /a change to an owner-only setting .* needs a person/

type KeyTable = [string, string, unknown][]

/** An agent's set, apply and reset of each key on a host with no window: refused, nothing written. */
async function expectAgentShellRefused(table: KeyTable): Promise<void> {
  vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
  for (const [key, value, stored] of table) {
    await expect(set(key, value), `set ${key}`).rejects.toThrow(NEEDS_A_PERSON)
    await expect(apply(key, value), `apply ${key}`).rejects.toThrow(NEEDS_A_PERSON)
    settings = { ...settings, [key]: stored }
    await expect(reset(key), `reset ${key}`).rejects.toThrow(NEEDS_A_PERSON)
  }
  expect(settingsWrites).toEqual([])
}

/** The same write from a paired computer's agent CLI (--environment). */
async function expectPairedAgentRefused(table: KeyTable): Promise<void> {
  const dispatcher = new RpcDispatcher({ runtime, methods: FORK_SETTINGS_METHODS })
  for (const [key, value] of table) {
    const response = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'fork.settings.update',
        params: { set: { [key]: JSON.parse(toJson(value)) }, callerAgentMarker: 'CLAUDECODE' }
      },
      { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } }
    )
    expect(response.ok, key).toBe(false)
    expect(JSON.stringify(response), key).toMatch(/an agent on a paired computer/)
  }
  expect(settingsWrites).toEqual([])
}

describe('gate, price, permission and card route settings need a person (BAD-1483)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(GATE_PRICE_PERMISSION_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(GATE_PRICE_PERMISSION_KEYS))

  it('asks in the app and writes after Allow; a person writes at once', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await set('forkReviewerGate', 'false')
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: forkReviewerGate.'])
    expect(settings.forkReviewerGate).toBe(false)

    vi.stubEnv('CLAUDECODE', '')
    for (const [key, value] of GATE_PRICE_PERMISSION_KEYS) {
      await set(key, value)
    }
    expect(asks).toHaveLength(1)
    expect(settingsWrites.map((write) => Object.keys(write)[0])).toEqual([
      'forkReviewerGate',
      ...GATE_PRICE_PERMISSION_KEYS.map(([key]) => key).filter((key) => key !== 'forkReviewerGate')
    ])
  })
})

// BAD-1549: what upstream's settings.update refuses to an agent caller, orca settings does not
// write for one either (the dispatcher check in settings-update-refusals.test.ts keeps it so).
const VALID_VALUES: Partial<Record<string, string>> = {
  customAcpAgents: '[]',
  customCliAgents: '[]'
}
const UPSTREAM_AGENT_REFUSED_KEYS: KeyTable = [
  ['automaticAccountSwitching', 'true', true],
  ['orchestrationWorkerAutoReleaseEnabled', 'false', false],
  ['allowedUncHosts', '["made-up-host"]', ['made-up-host']]
]

describe('settings upstream keeps from agents need a person in orca settings too (BAD-1549)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(UPSTREAM_AGENT_REFUSED_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(UPSTREAM_AGENT_REFUSED_KEYS))

  it("refuses an agent's write of every key upstream takes only from a paired desktop app", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    for (const key of PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS) {
      const current = settings[key]
      const value =
        VALID_VALUES[key] ??
        (typeof current === 'number' ? String(current + 1) : String(current !== true))
      await expect(set(key, value), key).rejects.toThrow(/needs a person|Settings screen/)
    }
    expect(settingsWrites).toEqual([])
  })

  it("writes them from a person's own terminal as before", async () => {
    for (const [key, value] of UPSTREAM_AGENT_REFUSED_KEYS) {
      await set(key, value)
    }
    expect(settings.automaticAccountSwitching).toBe(true)
    expect(settings.orchestrationWorkerAutoReleaseEnabled).toBe(false)
    expect(settings.allowedUncHosts).toEqual(['made-up-host'])
  })
})

// BAD-1475: the switches with which a person takes the browser or the managed agent hooks (and with
// them the command guards of new terminals) away from agents.
const HOOK_AND_BROWSER_KEYS: KeyTable = [
  ['agentBrowserUseEnabled', 'false', false],
  ['agentStatusHooksEnabled', 'false', false],
  ['disabledTuiAgents', '["codex"]', ['codex']]
]

describe('Agent Browser Use and the agent hooks switches need a person (BAD-1475)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(HOOK_AND_BROWSER_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(HOOK_AND_BROWSER_KEYS))

  it('keeps browser calls refused to agents until a person allows Agent Browser Use back on', async () => {
    setAgentBrowserUseEnabledResolver(() => settings.agentBrowserUseEnabled !== false)
    try {
      settings = { ...settings, agentBrowserUseEnabled: false }
      const agentBrowserCall = () =>
        assertTeamAllowsBrowserRpc('browser.goto', { kind: 'local-cli' })
      vi.stubEnv('CLAUDECODE', '1')
      await expect(set('agentBrowserUseEnabled', 'true')).rejects.toThrow(NEEDS_A_PERSON)
      expect(agentBrowserCall).toThrow(/Agent Browser Use is turned off/)

      const asks: PairingPersonAsk[] = []
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return true
      })
      await set('agentBrowserUseEnabled', 'true')
      expect(asks.map((ask) => ask.detail)).toEqual(['Settings: agentBrowserUseEnabled.'])
      expect(agentBrowserCall).not.toThrow()
    } finally {
      setAgentBrowserUseEnabledResolver(null)
    }
  })
})

// BAD-1590: which Tasks the reviewer gate reviews, how many rounds it sends back, and the watch on
// a settled Task's later pushes; the gate itself stays on, so these narrowed it without a person.
const REVIEW_SCOPE_KEYS: KeyTable = [
  ['forkReviewerGateAllTasks', 'false', true],
  ['forkReviewerGateMaxRounds', '9', 5],
  ['forkCompletionContractLaterPushHours', '0', 12]
]

describe('the reviewer gate scope and the later-push watch need a person (BAD-1590)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(REVIEW_SCOPE_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(REVIEW_SCOPE_KEYS))

  it('asks in the app and writes after Allow; a person writes at once', async () => {
    settings = { ...settings, forkReviewerGateAllTasks: true }
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await set('forkReviewerGateAllTasks', 'false')
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: forkReviewerGateAllTasks.'])
    expect(settings.forkReviewerGateAllTasks).toBe(false)

    vi.stubEnv('CLAUDECODE', '')
    await set('forkReviewerGateMaxRounds', '9')
    await set('forkCompletionContractLaterPushHours', '0')
    expect(asks).toHaveLength(1)
    expect(settings.forkReviewerGateMaxRounds).toBe(9)
    expect(settings.forkCompletionContractLaterPushHours).toBe(0)
  })
})

// BAD-1577: the switch that skips the app's confirmation before a usage reset is spent.
const RESET_CONFIRM_KEYS: KeyTable = [['skipCodexRateLimitResetConfirm', 'true', true]]

describe('skipping the usage reset confirmation needs a person (BAD-1577)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(RESET_CONFIRM_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(RESET_CONFIRM_KEYS))

  it("writes it from a person's own terminal as before", async () => {
    await set('skipCodexRateLimitResetConfirm', 'true')
    expect(settings.skipCodexRateLimitResetConfirm).toBe(true)
  })
})

// BAD-1582: switches that widen what agents may run, spend or merge, and the caps on how many run
// and how far automations and bot rooms chain (both directions ask).
const WIDENING_KEYS: KeyTable = [
  ['botsEnabled', 'false', false],
  ['claudeAgentTeamsMode', 'in-process', 'in-process'],
  ['forkPrBabysitAutoMerge', 'true', true],
  ['forkLimitSwitchToApiKeys', 'true', true],
  ['providerAccountOrder', '{"claude":["made-up-account"]}', { claude: ['made-up-account'] }],
  ['forkAgentQueueMaxLive', '40', 3],
  ['forkAutomationChainMaxDepth', '10', 2],
  ['forkBotRoomHopLimit', '0', 3]
]

describe('bots, teams, auto-merge, billing, account order and the caps need a person (BAD-1582)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(WIDENING_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(WIDENING_KEYS))

  it('keeps Bots off until a person allows them back on, and a person writes at once', async () => {
    settings = { ...settings, botsEnabled: false }
    vi.stubEnv('CLAUDECODE', '1')
    await expect(set('botsEnabled', 'true')).rejects.toThrow(NEEDS_A_PERSON)
    expect(settings.botsEnabled).toBe(false)
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await set('botsEnabled', 'true')
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: botsEnabled.'])
    expect(settings.botsEnabled).toBe(true)

    vi.stubEnv('CLAUDECODE', '')
    for (const [key, value] of WIDENING_KEYS) {
      await set(key, value)
    }
    expect(asks).toHaveLength(1)
    expect(settings.forkBotRoomHopLimit).toBe(0)
    expect(settings.forkAgentQueueMaxLive).toBe(40)
  })

  it("holds an agent's `orca profiles set`, which saves a permission mode, and lets a person's go", async () => {
    const profile = (name: string) =>
      FORK_AGENT_PROFILE_HANDLERS['profiles set'](
        cli([
          ['name', name],
          ['agent', 'claude'],
          ['permission-mode', 'full-access']
        ])
      )
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(profile('made-up-agent-profile')).rejects.toThrow(NEEDS_A_PERSON)
    expect(settingsWrites).toEqual([])
    vi.stubEnv('CODEX_THREAD_ID', '')
    await profile('made-up-person-profile')
    expect(settings.forkAgentProfiles?.map((entry) => entry.name)).toEqual([
      'made-up-person-profile'
    ])
  })
})

// BAD-1625: the chats a person paused in the Decision inbox, the sweep's mode and the usage-limit
// resume switches. An empty paused list resumes every chat, the resume BAD-1584 asks a person for.
const IDLE_SWEEP_KEYS: KeyTable = [
  ['forkIdleSweepPaused', '[]', ['made-up-chat-1', 'made-up-chat-2']],
  ['forkIdleSweepMode', 'off', 'wake'],
  ['forkLimitResume', 'false', false],
  ['nativeChatAutoContinueAfterUsageLimit', 'false', false]
]

describe('the paused chats, the idle sweep mode and the usage-limit resume need a person (BAD-1625)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(IDLE_SWEEP_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(IDLE_SWEEP_KEYS))

  it("keeps a paused chat paused until a person allows the agent's shorter list; a person writes at once", async () => {
    settings = { ...settings, forkIdleSweepPaused: ['made-up-chat-1', 'made-up-chat-2'] }
    vi.stubEnv('CLAUDECODE', '1')
    await expect(set('forkIdleSweepPaused', '["made-up-chat-2"]')).rejects.toThrow(NEEDS_A_PERSON)
    expect(settings.forkIdleSweepPaused).toEqual(['made-up-chat-1', 'made-up-chat-2'])
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await set('forkIdleSweepPaused', '["made-up-chat-2"]')
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: forkIdleSweepPaused.'])
    expect(settings.forkIdleSweepPaused).toEqual(['made-up-chat-2'])

    vi.stubEnv('CLAUDECODE', '')
    await reset('forkIdleSweepPaused')
    await set('forkIdleSweepMode', 'off')
    expect(asks).toHaveLength(1)
    expect(settings.forkIdleSweepPaused ?? []).toEqual([])
    expect(settings.forkIdleSweepMode).toBe('off')
  })
})

// BAD-1629: which builds this host installs. The dev channel offers unconfirmed builds of main and
// checks every 10 minutes; the stock keys decide whether a build installs by itself, or at all, and
// how long a release waits.
const UPDATE_KEYS: KeyTable = [
  ['forkUpdateChannel', 'dev', 'dev'],
  ['automaticUpdateMode', 'auto', 'auto'],
  ['automaticUpdates', 'true', true],
  ['updateDelayDays', '0', 7]
]

describe('the update channel and the update keys need a person (BAD-1629)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(UPDATE_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(UPDATE_KEYS))

  it('keeps the channel on release until a person allows dev, and a person writes at once', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    await expect(set('forkUpdateChannel', 'dev')).rejects.toThrow(NEEDS_A_PERSON)
    expect(settings.forkUpdateChannel ?? 'release').toBe('release')
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    await expect(set('forkUpdateChannel', 'dev')).rejects.toThrow(/needs a person/)
    expect(settings.forkUpdateChannel ?? 'release').toBe('release')
    allow = true
    await set('forkUpdateChannel', 'dev')
    expect(asks.map((ask) => ask.detail)).toEqual([
      'Settings: forkUpdateChannel.',
      'Settings: forkUpdateChannel.'
    ])
    expect(settings.forkUpdateChannel).toBe('dev')

    vi.stubEnv('CLAUDECODE', '')
    await set('forkUpdateChannel', 'release')
    await set('automaticUpdateMode', 'off')
    await set('updateDelayDays', '3')
    expect(asks).toHaveLength(2)
    expect(settings.forkUpdateChannel).toBe('release')
    expect(settings.automaticUpdateMode).toBe('off')
    expect(settings.updateDelayDays).toBe(3)
  })
})

// BAD-1683: with forkServerUpdateAuto on, this desktop installs its own version on every paired
// server by itself; which build the servers run is the owner's, as `orca servers update` is.
const SERVER_UPDATE_KEYS: KeyTable = [['forkServerUpdateAuto', 'true', true]]

describe('the automatic server update switch needs a person (BAD-1683)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(SERVER_UPDATE_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(SERVER_UPDATE_KEYS))

  it("writes once a person allows it, and a person's own shell writes at once", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await set('forkServerUpdateAuto', 'true')
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: forkServerUpdateAuto.'])
    expect(settings.forkServerUpdateAuto).toBe(true)
    vi.stubEnv('CLAUDECODE', '')
    await set('forkServerUpdateAuto', 'false')
    expect(asks).toHaveLength(1)
    expect(settings.forkServerUpdateAuto).toBe(false)
  })
})

// BAD-1912: the Android clipboard sync decides what lands on the clipboard the person pastes from.
const ANDROID_CLIPBOARD_KEYS: KeyTable = [['mobileEmulatorAndroidClipboardSync', 'false', false]]

describe('the Android clipboard sync needs a person (BAD-1912)', () => {
  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(ANDROID_CLIPBOARD_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(ANDROID_CLIPBOARD_KEYS))

  it('a person writes it at once', async () => {
    await set('mobileEmulatorAndroidClipboardSync', 'false')
    expect(settings.mobileEmulatorAndroidClipboardSync).toBe(false)
  })
})

// BAD-2071: an older build saved only the switch. With no saved mode, upstream v1.4.319 reads checks
// back on as auto from the next start, so the switch chooses what the host installs.
const AGENT_CLI_CHECK_KEYS: KeyTable = [['checkAgentCliUpdates', 'true', false]]

describe('the agent CLI update check switch needs a person (BAD-2071)', () => {
  /** The mode after the next start, which records the app's default as the host does. */
  const modeAfterRestart = () => {
    const next = nextAgentCliAutoUpdateDefault(settings, false, '1.4.321', 1)
    return resolveAgentCliUpdateMode(
      next ? { ...settings, agentCliAutoUpdateDefault: next } : settings
    )
  }

  it("refuses an agent's set, reset and apply on a host with no window, writing nothing", () =>
    expectAgentShellRefused(AGENT_CLI_CHECK_KEYS))

  it("refuses a paired computer's agent CLI (--environment) like a local agent's shell", () =>
    expectPairedAgentRefused(AGENT_CLI_CHECK_KEYS))

  it('keeps installs off for an owner who switched checks off in an older build', async () => {
    settings = { ...settings, checkAgentCliUpdates: false }
    delete settings.agentCliUpdateMode
    vi.stubEnv('CLAUDECODE', '1')
    await expect(set('checkAgentCliUpdates', 'true')).rejects.toThrow(NEEDS_A_PERSON)
    await expect(reset('checkAgentCliUpdates')).rejects.toThrow(NEEDS_A_PERSON)
    expect(modeAfterRestart()).toBe('off')

    vi.stubEnv('CLAUDECODE', '')
    await set('checkAgentCliUpdates', 'true')
    expect(settings.checkAgentCliUpdates).toBe(true)
    expect(modeAfterRestart()).toBe('auto')
  })
})
