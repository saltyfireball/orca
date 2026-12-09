// BAD-1449: upstream's settings.update, settings.mutateAgentLaunch and
// settings.updateTerminalQuickCommands ask for a person before the orca CLI's transport writes an
// owner-only key, so an agent cannot skip `orca settings`' question by calling the RPC itself.
// Through the runtime socket with the owner's token (RuntimeClient), the RPC admission, the real
// methods, the real runtime and a real profile store in a temporary folder.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { CLIENT_UI_METHODS } from '../../runtime/rpc/methods/client-state/client-ui'
import { RuntimeClient } from '../../../cli/runtime/client'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkSettingsRpcPerson } from './settings-rpc-person'

// Keep settings.update off the real ~/.claude directory.
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

let rpcDir: string
let store: Store
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-settings-rpc-person-'))
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-settings-rpc-person-rpc-'))
  store = createStore()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  runtime = new OrcaRuntimeService(store as never)
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...CLIENT_UI_METHODS],
    userDataPath: rpcDir,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.restoreAllMocks()
  await server.stop()
  await closeTestStores()
  rmSync(rpcDir, { recursive: true, force: true })
  rmSync(testState.dir, { recursive: true, force: true })
})

const cliCall = (method: string, params: unknown) =>
  new RuntimeClient(rpcDir, 10_000, null, null).call(method, params)

const OWNER_ONLY_WRITES: [string, unknown][] = [
  ['settings.update', { agentDefaultArgs: { claude: '--made-up-flag' } }],
  ['settings.update', { agentDefaultEnv: { claude: { MADE_UP_VAR: '1' } } }],
  [
    'settings.mutateAgentLaunch',
    { type: 'command', agent: 'claude', value: '/opt/example/fake-claude' }
  ],
  [
    'settings.mutateAgentLaunch',
    { type: 'environment-set', agent: 'claude', name: 'MADE_UP_VAR', value: '1' }
  ],
  [
    'settings.updateTerminalQuickCommands',
    {
      mutation: {
        type: 'upsert',
        command: { id: 'q1', label: 'Example', command: 'echo example', appendEnter: true }
      }
    }
  ]
]

const ownerOnly = () => {
  const settings = store.getSettings()
  return {
    args: settings.agentDefaultArgs?.claude,
    env: settings.agentDefaultEnv?.claude,
    cmd: settings.agentCmdOverrides?.claude,
    quick: settings.terminalQuickCommands?.length ?? 0
  }
}

describe('upstream settings RPCs ask for a person before the orca CLI writes an owner-only key (BAD-1449)', () => {
  it('refuses the orca CLI on a host with no window, naming the RPC caller, and writes nothing', async () => {
    const before = ownerOnly()
    for (const [method, params] of OWNER_ONLY_WRITES) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /an owner-only setting .* needs a person, and the orca CLI on this host, calling the settings RPC directly asked\. This host has no Orca window/
      )
    }
    expect(ownerOnly()).toEqual(before)
  })

  it('asks in the app with the keys it would change, and writes only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    const before = ownerOnly()
    for (const [method, params] of OWNER_ONLY_WRITES) {
      await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
    }
    expect(ownerOnly()).toEqual(before)
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['guard-setting', 'Settings: agentDefaultArgs.'],
      ['guard-setting', 'Settings: agentDefaultEnv.'],
      ['guard-setting', 'Settings: agentCmdOverrides.'],
      ['guard-setting', 'Settings: agentDefaultEnv.'],
      ['guard-setting', 'Settings: terminalQuickCommands.']
    ])
    allow = true
    for (const [method, params] of OWNER_ONLY_WRITES) {
      await cliCall(method, params)
    }
    const after = ownerOnly()
    expect(after.cmd).toBe('/opt/example/fake-claude')
    expect(after.env).toMatchObject({ MADE_UP_VAR: '1' })
    expect(after.quick).toBe(1)
  })

  it('lets the orca CLI write keys that are not owner-only with no question', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await cliCall('settings.update', { compactWorktreeCards: true })
    await cliCall('settings.mutateAgentLaunch', { type: 'default', agent: 'codex' })
    expect(store.getSettings().compactWorktreeCards).toBe(true)
    expect(store.getSettings().defaultTuiAgent).toBe('codex')
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('upstream settings RPCs by caller (BAD-1449)', () => {
  const dispatch = (
    method: string,
    params: unknown,
    options: Parameters<RpcDispatcher['dispatch']>[1]
  ) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: '1', authToken: 'owner', method, params },
      options
    )

  it("refuses a paired computer's orca CLI like this host's", async () => {
    const before = ownerOnly()
    for (const [method, params] of OWNER_ONLY_WRITES) {
      const response = await dispatch(method, params, {
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
      })
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(/the orca CLI on a paired computer/)
    }
    expect(ownerOnly()).toEqual(before)
  })

  it('lets the Orca window and a paired window write at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const window = await dispatch(
      'settings.mutateAgentLaunch',
      { type: 'command', agent: 'claude', value: '/opt/example/window-claude' },
      { caller: { kind: 'desktop' } }
    )
    expect(window.ok).toBe(true)
    const paired = await dispatch(
      'settings.update',
      { agentDefaultEnv: { claude: { PAIRED_VAR: '1' } } },
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' }
    )
    expect(paired.ok).toBe(true)
    expect(ownerOnly().cmd).toBe('/opt/example/window-claude')
    expect(ownerOnly().env).toMatchObject({ PAIRED_VAR: '1' })
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('upstream settings RPCs and the permission mode (BAD-1483)', () => {
  const PERMISSION_WRITES: [string, unknown][] = [
    ['settings.update', { nativeChatPermissionMode: 'accept-edits' }],
    ['settings.mutateAgentLaunch', { type: 'permission', choice: 'accept-edits' }],
    ['settings.mutateAgentLaunch', { type: 'permission', choice: 'ask', agent: 'codex' }]
  ]
  const permission = () => {
    const settings = store.getSettings()
    return {
      chat: settings.nativeChatPermissionMode,
      all: settings.agentPermissionDefault,
      own: settings.agentPermissionOverrides
    }
  }

  it("refuses the orca CLI's write of a permission mode on a host with no window", async () => {
    const before = permission()
    for (const [method, params] of PERMISSION_WRITES) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /needs a person, and the orca CLI on this host, calling the settings RPC directly asked/
      )
    }
    expect(permission()).toEqual(before)
  })

  it('lets the Orca window set it at once', async () => {
    const response = await new RpcDispatcher({
      runtime,
      methods: CLIENT_UI_METHODS
    }).dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'settings.update',
        params: { nativeChatPermissionMode: 'accept-edits' }
      },
      { caller: { kind: 'desktop' } }
    )
    expect(response.ok).toBe(true)
    expect(store.getSettings().nativeChatPermissionMode).toBe('accept-edits')
  })
})

describe('upstream settings RPCs and the agent hooks switches (BAD-1475)', () => {
  it("refuses the orca CLI's hooks switch and one agent's availability on a host with no window", async () => {
    const before = store.getSettings()
    for (const [method, params] of [
      ['settings.update', { agentStatusHooksEnabled: false }],
      ['settings.mutateAgentLaunch', { type: 'availability', agent: 'codex', enabled: false }]
    ] as const) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /needs a person, and the orca CLI on this host, calling the settings RPC directly asked/
      )
    }
    expect(store.getSettings().agentStatusHooksEnabled).toBe(before.agentStatusHooksEnabled)
    expect(store.getSettings().disabledTuiAgents).toEqual(before.disabledTuiAgents)
  })

  it('refuses the agent limits orca settings refuses to an agent caller, and lets a person through', async () => {
    const ctx = (caller: Parameters<typeof forkSettingsRpcPerson>[0]['caller']) => ({
      caller,
      runtime
    })
    for (const caller of [
      { kind: 'local-cli' } as const,
      { kind: 'paired-device', deviceId: 'device-1', agent: true } as const
    ]) {
      await expect(
        forkSettingsRpcPerson(ctx(caller), ['forkApprovalRisk', 'compactWorktreeCards']),
        caller.kind
      ).rejects.toThrow(/forkApprovalRisk limit what agents may do/)
    }
    await expect(
      forkSettingsRpcPerson(ctx({ kind: 'desktop' }), ['forkApprovalRisk'])
    ).resolves.toBeUndefined()
  })
})

describe('upstream settings.update and the account order (BAD-1582)', () => {
  it('holds the orca CLI writing the order accounts are switched in, which upstream lets through', async () => {
    const before = store.getSettings().providerAccountOrder
    await expect(
      cliCall('settings.update', { providerAccountOrder: { claude: ['made-up-account'] } })
    ).rejects.toThrow(/needs a person, and the orca CLI on this host/)
    expect(store.getSettings().providerAccountOrder).toEqual(before)
  })
})

describe('upstream settings.update and the update keys (BAD-1629)', () => {
  // None of the four is in upstream's settings.update schema, so that RPC writes them for no caller;
  // orca settings writes them through fork.settings.update, where an agent's write waits for a
  // person (owner-settings-person.test.ts). If upstream adds them, forkSettingsRpcPerson asks.
  const UPDATE_WRITES: Record<string, unknown>[] = [
    { forkUpdateChannel: 'dev' },
    { automaticUpdateMode: 'off' },
    { automaticUpdates: true },
    { updateDelayDays: 30 }
  ]
  const updates = () => {
    const settings = store.getSettings()
    return [
      settings.forkUpdateChannel,
      settings.automaticUpdateMode,
      settings.automaticUpdates,
      settings.updateDelayDays
    ]
  }

  it('refuses the orca CLI on this host and on a paired computer, writing nothing', async () => {
    setForkPairingPersonConfirm(async () => false)
    const before = updates()
    for (const params of UPDATE_WRITES) {
      const key = Object.keys(params)[0]
      await expect(cliCall('settings.update', params), key).rejects.toThrow(
        /needs a person|Unrecognized key/
      )
      const response = await new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
        { id: '1', authToken: 'owner', method: 'settings.update', params },
        { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } }
      )
      expect(response.ok, key).toBe(false)
    }
    expect(updates()).toEqual(before)
  })
})
