// BAD-1475: `orca agent hooks off` switches off the managed hooks, and with them the command
// guards of new terminals, so an agent's shell waits for a person (refused with no window) and,
// when no app answers, is refused before the CLI writes the settings file itself. Through the real
// CLI handler, the runtime socket with the owner's token, the RPC admission and fork.settings.update;
// only the settings store and the hook files and profile files behind them are stubbed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_SETTINGS_METHODS } from '../../runtime/rpc/methods/fork/fork-settings'
import { CLIENT_UI_METHODS } from '../../runtime/rpc/methods/client-state/client-ui'
import { RuntimeClient } from '../../../cli/runtime/client'
import { AGENT_HOOK_HANDLERS } from '../../../cli/agents/agent-hooks'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { forkCaptureSettingsSet } from '../settings-cli/settings-cli-apply'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

const disk = vi.hoisted(() => ({ writes: [] as boolean[] }))

// The hook files in the home folder and the profile store on disk are not this test's to touch.
vi.mock('../../agent-hooks/installation/managed-agent-hook-controls', () => ({
  getManagedAgentHookStatuses: () => [],
  applyAgentStatusHooksEnabled: async () => []
}))
vi.mock('../../persistence/profile-state/offline-access/profile-state-offline-settings', () => ({
  resolveAgentHookSettingsPath: () => '/made-up/settings.json',
  readAgentHookSettingsFromProfileState: () => ({
    agentStatusHooksEnabled: true,
    disabledTuiAgents: []
  }),
  assertOfflineProfileStateMutationRuntime: () => {},
  updateAgentHookSettingsFromProfileState: (_location: unknown, enabled: boolean) => {
    disk.writes.push(enabled)
    return { settingsPath: '/made-up/settings.json', settings: { disabledTuiAgents: [] } }
  }
}))
vi.mock('../../persistence/profile-state/access/profile-state-access', () => ({
  acquireProfileStateMaintenance: () => ({ release: () => {} }),
  acquireProfileStateRuntimeAdmission: () => ({ release: () => {} })
}))
vi.mock('../../../cli/profiles/profile-state-location', () => ({
  getActiveProfileStateLocation: () => ({
    dataFile: '/made-up/orca-data.json',
    databaseFile: '/made-up/profile-state.db',
    profileId: 'made-up'
  })
}))

type Store = ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>

let userDataPath: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let settings: GlobalSettings
let writes: Record<string, unknown>[]

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-agent-hooks-person-'))
  runtime = new OrcaRuntimeService()
  settings = { ...getDefaultSettings('/home/someone'), agentStatusHooksEnabled: true }
  writes = []
  disk.writes = []
  const store = { getSettings: () => settings }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fork.settings reads only getSettings.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue(store as unknown as Store)
  const write = async (update: Record<string, unknown>) => {
    writes.push(update)
    settings = { ...settings, ...update }
    return settings
  }
  forkCaptureSettingsSet((_event, update) => write(update))
  // Upstream's settings.update, which this command called before BAD-1475, writes the same store.
  vi.spyOn(runtime.parts.commands.clientSettings, 'update').mockImplementation(
    async (update) => (await write(update)) as never
  )
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...FORK_SETTINGS_METHODS, ...CLIENT_UI_METHODS],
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

const hooks = (verb: 'on' | 'off', path = userDataPath) =>
  AGENT_HOOK_HANDLERS[`agent hooks ${verb}`]({
    client: new RuntimeClient(path, 10_000, null, null),
    flags: new Map(),
    cwd: path,
    json: true
  })

describe('orca agent hooks off needs a person when an agent asks (BAD-1475)', () => {
  it('refuses an agent with no window to ask in, and the hooks stay on', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(hooks('off')).rejects.toThrow(
      /owner-only setting .* needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked/
    )
    expect(writes).toEqual([])
    expect(settings.agentStatusHooksEnabled).toBe(true)
  })

  it("switches off after the person allows it, and at once from a person's own terminal", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    await hooks('off')
    expect(asks.map((ask) => ask.detail)).toEqual(['Settings: agentStatusHooksEnabled.'])
    expect(settings.agentStatusHooksEnabled).toBe(false)

    vi.stubEnv('CLAUDECODE', '')
    await hooks('on')
    await hooks('off')
    expect(asks).toHaveLength(1)
    expect(writes).toEqual([
      { agentStatusHooksEnabled: false },
      { agentStatusHooksEnabled: true },
      { agentStatusHooksEnabled: false }
    ])
  })

  it('refuses an agent before writing the settings file when no app answers', async () => {
    const noApp = mkdtempSync(join(tmpdir(), 'orca-agent-hooks-no-app-'))
    try {
      vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
      await expect(hooks('off', noApp)).rejects.toThrow(
        /switching the agent hooks needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked\. No Orca app answers/
      )
      vi.stubEnv('CODEX_THREAD_ID', '')
      vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term-1')
      await expect(hooks('off', noApp)).rejects.toThrow(/a command in Orca terminal term-1 asked/)
      expect(disk.writes).toEqual([])

      vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
      await hooks('off', noApp)
      expect(disk.writes).toEqual([false])
    } finally {
      rmSync(noApp, { recursive: true, force: true })
    }
  })
})
