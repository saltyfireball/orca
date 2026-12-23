// BAD-1577: spending a Claude usage reset or a Codex reset credit waits for a person when the orca
// CLI calls the RPC (an agent on this host, or over a device's pairing); the app's window, a paired
// window and a phone spend at once. Through the runtime socket with the owner's token, the RPC
// admission and the real accounts methods; only the services that would spend are stand-ins.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import * as limitedAgents from '../../runtime/agent-session/installation/manual-switch-limited-agents'
import { ACCOUNT_METHODS } from '../../runtime/rpc/methods/accounts/accounts'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'

type RateLimits = ReturnType<OrcaRuntimeService['requireUsageRateLimits']>

const SPENDS: [string, unknown][] = [
  [
    'accounts.useClaudeResetGrant',
    { accountId: 'account-1', grantId: 'grant-1', requestId: 'request-1' }
  ],
  [
    'accounts.consumeCodexResetCredit',
    {
      idempotencyKey: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      expectedScope: {
        target: { runtime: 'host', wslDistro: null },
        accountId: 'account-2',
        accountRevision: 1,
        offerRevision: 'v1:made-up'
      }
    }
  ]
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let spent: string[]

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-reset-spend-person-'))
  runtime = new OrcaRuntimeService()
  spent = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method calls only useClaudeResetGrant.
  vi.spyOn(runtime, 'requireUsageRateLimits').mockReturnValue({
    useClaudeResetGrant: async () => {
      spent.push('claude')
      return { ok: true }
    }
  } as unknown as RateLimits)
  vi.spyOn(runtime, 'consumeCodexRateLimitResetCredit').mockImplementation(async () => {
    spent.push('codex')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method returns it as is.
    return { ok: true } as never
  })
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...ACCOUNT_METHODS],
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
  rmSync(rpcDir, { recursive: true, force: true })
})

const cliCall = (method: string, params: unknown) =>
  new RuntimeClient(rpcDir, 10_000, null, null).call(method, params)

const dispatch = (
  method: string,
  params: unknown,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) =>
  new RpcDispatcher({ runtime, methods: ACCOUNT_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe('spending a usage reset needs a person (BAD-1577)', () => {
  it('refuses the orca CLI on a host with no window, and spends nothing', async () => {
    for (const [method, params] of SPENDS) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /spending one of an account's usage resets.* needs a person, and the orca CLI on this host, calling the accounts RPC directly asked\. This host has no Orca window/
      )
    }
    expect(spent).toEqual([])
  })

  it('asks in the app and spends only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    for (const [method, params] of SPENDS) {
      await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
    }
    expect(spent).toEqual([])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['spend-usage-reset', 'Claude usage reset.'],
      ['spend-usage-reset', 'Codex reset credit.']
    ])
    allow = true
    for (const [method, params] of SPENDS) {
      await cliCall(method, params)
    }
    expect(spent).toEqual(['claude', 'codex'])
  })

  it("refuses a paired computer's orca CLI on the host that owns the account", async () => {
    for (const [method, params] of SPENDS) {
      const response = await dispatch(method, params, {
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
      })
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(/the orca CLI on a paired computer/)
    }
    expect(spent).toEqual([])
  })

  it('lets the Orca window, a paired window and a phone spend at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'desktop' } },
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    ] as const) {
      for (const [method, params] of SPENDS) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${options.caller.deviceId ?? 'desktop'}`).toBe(true)
      }
    }
    expect(spent).toHaveLength(6)
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('continuing the agents a usage limit stopped (BAD-2081)', () => {
  const method = 'accounts.continueLimitedAgents'
  const params = {
    provider: 'codex',
    accountId: 'account-2',
    switchedAt: 1,
    cutIds: ['chat-1:turn-1']
  }

  beforeEach(() => {
    vi.spyOn(limitedAgents, 'usageLimitedAgents').mockImplementation(async () => {
      spent.push('continued')
      return { switchedAt: 1, accountLabel: '', agents: [], action: 'continue' }
    })
  })

  it('waits for a person when an agent calls it by hand, and continues nothing without a yes', async () => {
    await expect(cliCall(method, params)).rejects.toThrow(/continuing the chats .* needs a person/)
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    await expect(cliCall(method, params)).rejects.toThrow(/needs a person/)
    expect(asks.map((ask) => ask.action)).toEqual(['continue-limited-agents'])
    expect(spent).toEqual([])
    allow = true
    await cliCall(method, params)
    expect(spent).toEqual(['continued'])
  })

  it('goes at once for a paired window, and asks nothing to list the stopped agents', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const caller = { kind: 'paired-device', deviceId: 'window-1' } as const
    expect((await dispatch(method, params, { caller, clientKind: 'runtime' })).ok).toBe(true)
    await cliCall('accounts.usageLimitedAgents', { provider: 'codex', accountId: 'account-2' })
    expect(spent).toEqual(['continued', 'continued'])
    expect(confirm).not.toHaveBeenCalled()
  })
})
