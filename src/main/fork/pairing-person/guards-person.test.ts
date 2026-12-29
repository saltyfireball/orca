// BAD-1443: `orca guards resume`, `guards cap` and `guards automation-cap` ask for a person when an
// agent's shell runs them, as the settings keys behind the same guards do since BAD-1393. Through
// the real CLI handlers, the runtime socket with the host's owner token, the RPC admission and the
// fork.guards methods; only the guard service behind them is in memory.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_AGENT_GUARDS_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-guards'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_GUARDS_HANDLERS } from '../../../cli/fork/guards-handlers'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { FORK_SETTINGS_HANDLERS } from '../../../cli/fork/settings-handlers'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

const guard = vi.hoisted(() => ({
  paused: new Set<string>(),
  caps: new Map<string, number>(),
  automationCaps: new Map<string, { runUsd?: number | null; dayUsd?: number | null }>()
}))
vi.mock('../agent-guards/agent-guards-service', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkAgentGuardList: async () => ({ entries: [], now: 1 }),
  forkAgentGuardResume: async (id: string) => {
    const was = guard.paused.delete(id)
    return { id, outcome: was ? 'resumed' : 'not-paused' }
  },
  forkAgentGuardSetCap: async (id: string, usd: number, run: boolean) => {
    guard.caps.set(id, usd)
    return {
      id,
      scope: run ? 'run' : 'chat',
      capUsd: usd > 0 ? usd : null,
      spentUsd: 0
    }
  },
  forkAgentGuardSetAutomationCap: async (
    id: string,
    caps: { runUsd?: number | null; dayUsd?: number | null }
  ) => {
    guard.automationCaps.set(id, caps)
    return {
      id,
      runCapUsd: caps.runUsd ?? 0,
      dayCapUsd: caps.dayUsd ?? 0,
      weekCapUsd: 0
    }
  }
}))

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let settings: GlobalSettings
let settingsWrites: Record<string, unknown>[]
type Store = ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-guards-person-'))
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
    methods: [...STATUS_METHODS, ...FORK_AGENT_GUARDS_METHODS, ...FORK_SETTINGS_METHODS],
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
  guard.paused = new Set(['chat-1'])
  guard.caps = new Map([['chat-1', 5]])
  guard.automationCaps = new Map()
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

const resume = () => FORK_GUARDS_HANDLERS['guards resume'](cli([['id', 'chat-1']]))
const cap = () =>
  FORK_GUARDS_HANDLERS['guards cap'](
    cli([
      ['id', 'chat-1'],
      ['usd', '9000']
    ])
  )
const automationCap = () =>
  FORK_GUARDS_HANDLERS['guards automation-cap'](
    cli([
      ['id', 'auto-1'],
      ['day', '700']
    ])
  )

const wakeLimit = () =>
  FORK_GUARDS_HANDLERS['guards wake-limit'](
    cli([
      ['target', 'chat-1'],
      ['limit', '0']
    ])
  )

const unchanged = () => {
  expect(guard.paused.has('chat-1')).toBe(true)
  expect(guard.caps.get('chat-1')).toBe(5)
  expect(guard.automationCaps.size).toBe(0)
}

describe('orca guards resume, cap and automation-cap need a person (BAD-1443)', () => {
  it("refuses an agent's shell on a host with no window, naming the action, and changes nothing", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(resume()).rejects.toThrow(
      /lifting a guard pause needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked\. This host has no Orca window/
    )
    await expect(cap()).rejects.toThrow(/a change to a chat's or a Run's spend cap needs a person/)
    await expect(automationCap()).rejects.toThrow(
      /a change to an automation's spend caps needs a person/
    )
    // BAD-2210: an agent held at the wake limit cannot raise it.
    await expect(wakeLimit()).rejects.toThrow(/woken with no person there needs a person/)
    unchanged()
  })

  it('refuses when the person says no in the app, and asks with what would change', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    await expect(resume()).rejects.toThrow(/needs a person/)
    await expect(cap()).rejects.toThrow(/needs a person/)
    await expect(automationCap()).rejects.toThrow(/needs a person/)
    await expect(wakeLimit()).rejects.toThrow(/needs a person/)
    unchanged()
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['guard-resume', 'Agent chat-1.'],
      ['guard-cap', 'Chat chat-1: $9000.00.'],
      ['automation-cap', 'Automation auto-1: per day $700.00.'],
      ['wake-limit', 'chat-1: no limit.']
    ])
  })

  it('asks when the terminal the CLI ran in hosts an agent, with no marker in its shell', async () => {
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_agent')
    vi.spyOn(runtime.parts.agents, 'getTerminalAgentStatus').mockImplementation(async (handle) => ({
      handle,
      isRunningAgent: handle === 'term_agent',
      status: 'working'
    }))
    await expect(resume()).rejects.toThrow(/the agent in terminal term_agent asked/)
    unchanged()
  })

  it("works at once from a person's own terminal, and lists for an agent", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await resume()
    await cap()
    await automationCap()
    expect(guard.paused.has('chat-1')).toBe(false)
    expect(guard.caps.get('chat-1')).toBe(9000)
    expect(guard.automationCaps.get('auto-1')).toEqual({
      runUsd: undefined,
      dayUsd: 700,
      weekUsd: undefined
    })
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await FORK_GUARDS_HANDLERS['guards list'](cli([]))
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('fork.guards over a pairing (BAD-1443)', () => {
  const dispatch = (
    method: string,
    params: Record<string, unknown>,
    options: Parameters<RpcDispatcher['dispatch']>[1]
  ) =>
    new RpcDispatcher({ runtime, methods: FORK_AGENT_GUARDS_METHODS }).dispatch(
      { id: '1', authToken: 'owner', method, params },
      options
    )

  it("refuses a paired computer's agent CLI like a local agent's shell", async () => {
    const options = {
      caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
    } as const
    const marker = { callerAgentMarker: 'CLAUDECODE' }
    for (const [method, params] of [
      ['fork.guards.resume', { id: 'chat-1', ...marker }],
      ['fork.guards.cap', { id: 'chat-1', usd: 9000, ...marker }],
      ['fork.guards.automationCap', { id: 'auto-1', day: 700, ...marker }]
    ] as const) {
      const response = await dispatch(method, params, options)
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(/an agent on a paired computer/)
    }
    unchanged()
  })

  it('lets the Orca window and a phone resume and cap at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const window = await dispatch(
      'fork.guards.resume',
      { id: 'chat-1' },
      {
        caller: { kind: 'desktop' }
      }
    )
    expect(window.ok).toBe(true)
    const phone = await dispatch(
      'fork.guards.cap',
      { id: 'chat-1', usd: 20 },
      {
        caller: { kind: 'paired-device', deviceId: 'phone-1' },
        clientKind: 'mobile'
      }
    )
    expect(phone.ok).toBe(true)
    expect(guard.paused.has('chat-1')).toBe(false)
    expect(guard.caps.get('chat-1')).toBe(20)
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('orca settings refuses the judge and reviewer commands (BAD-1443)', () => {
  const KEYS = ['forkGoalJudgeCommand', 'forkReviewerClaudeCommand', 'forkReviewerCodexCommand']

  it('refuses set and reset for an agent and a person alike, writing nothing', async () => {
    for (const marker of ['thread-1', '']) {
      vi.stubEnv('CODEX_THREAD_ID', marker)
      for (const key of KEYS) {
        await expect(
          FORK_SETTINGS_HANDLERS['settings set'](
            cli([
              ['key', key],
              ['value', 'echo met']
            ])
          ),
          key
        ).rejects.toThrow(/the app runs this command/)
        await expect(
          FORK_SETTINGS_HANDLERS['settings reset'](cli([['key', key]])),
          key
        ).rejects.toThrow(/the app runs this command/)
      }
    }
    expect(settingsWrites).toEqual([])
  })
})
