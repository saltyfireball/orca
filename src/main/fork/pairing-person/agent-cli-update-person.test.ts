// BAD-1788: upstream's agentCliUpdate.run and agentCliUpdate.autoRun, which no orca command calls,
// wait for a person when the orca CLI calls them (an agent speaking the RPC by hand, on this host or
// over a device's pairing); the app's window, a paired window and a phone go at once, and check,
// autoPlan and autoResult go as before. Through the runtime socket with the owner's token, the RPC
// admission and the real agentCliUpdate methods; the updater itself is a stand-in that only records
// which method reached it, so no CLI is installed.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import * as agentCliAutoUpdateModule from '../../runtime/construction/runtime-agent-cli-auto-update'
import { AGENT_CLI_UPDATE_METHODS } from '../../runtime/rpc/methods/host-management/agent-cli-update'
import { RuntimeClient } from '../../../cli/runtime/client'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { FORK_AGENT_CLI_UPDATE_HELD, FORK_AGENT_CLI_UPDATE_OPEN } from './agent-cli-update-person'

const reached = vi.hoisted(() => new Set<string>())

vi.mock('../../agent-cli-update/agent-cli-update-service', () => ({
  runAgentCliUpdate: async () => {
    reached.add('agentCliUpdate.run')
    return { ok: true }
  },
  checkAgentCliUpdates: async () => {
    reached.add('agentCliUpdate.check')
    return { updates: [] }
  },
  onAgentCliUpdateFinished: () => () => {}
}))

const HELD: [string, unknown][] = [
  ['agentCliUpdate.run', { agent: 'codex' }],
  ['agentCliUpdate.autoRun', { agent: 'claude', requestId: 'req-1', targetVersion: '9.8.7' }]
]
const OPEN: [string, unknown][] = [
  ['agentCliUpdate.check', {}],
  ['agentCliUpdate.autoPlan', { agent: 'claude' }],
  ['agentCliUpdate.autoResult', { requestId: 'req-1' }]
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-agent-cli-update-person-'))
  runtime = new OrcaRuntimeService()
  reached.clear()
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({})
  } as unknown as ReturnType<OrcaRuntimeService['parts']['host']['requireStore']>)
  const runner = {
    autoRun: async () => {
      reached.add('agentCliUpdate.autoRun')
      return { outcome: 'deferred' }
    },
    autoPlan: async () => {
      reached.add('agentCliUpdate.autoPlan')
      return null
    },
    autoResult: async () => {
      reached.add('agentCliUpdate.autoResult')
      return null
    }
  }
  vi.spyOn(agentCliAutoUpdateModule, 'agentCliAutoUpdate').mockReturnValue({
    dispose: () => {},
    ready: Promise.resolve(),
    get: async () => runner
  } as unknown as ReturnType<typeof agentCliAutoUpdateModule.agentCliAutoUpdate>)
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...AGENT_CLI_UPDATE_METHODS],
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
  new RpcDispatcher({ runtime, methods: AGENT_CLI_UPDATE_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe("an agent's agentCliUpdate.run and autoRun need a person (BAD-1788)", () => {
  it('classifies every method upstream defines as held or open', () => {
    expect(AGENT_CLI_UPDATE_METHODS.map((m) => m.name).sort()).toEqual(
      [...Object.keys(FORK_AGENT_CLI_UPDATE_HELD), ...FORK_AGENT_CLI_UPDATE_OPEN].sort()
    )
  })

  it('refuses the orca CLI on a host with no window, and lets the reads go', async () => {
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /installing a new build of an agent CLI on this host .* needs a person, and the orca CLI on this host, calling the agentCliUpdate RPC directly asked\. This host has no Orca window/
      )
    }
    expect([...reached]).toEqual([])
    for (const [method, params] of OPEN) {
      await expect(cliCall(method, params), method).resolves.toBeDefined()
    }
    expect([...reached].sort()).toEqual(OPEN.map(([name]) => name).sort())
  })

  it('asks in the app, names the CLI and version, and goes only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
    }
    expect([...reached]).toEqual([])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['agent-cli-update', 'Update the codex CLI on this host.'],
      ['agent-cli-update', 'Install claude CLI version 9.8.7 on this host (request req-1).']
    ])
    allow = true
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).resolves.toBeDefined()
    }
    expect([...reached].sort()).toEqual(HELD.map(([name]) => name).sort())
    for (const [method, params] of OPEN) {
      await cliCall(method, params)
    }
    expect(asks).toHaveLength(2 * HELD.length)
  })

  it('asks a person before the orca CLI sets how agent CLIs update (v1.4.310 consentSet)', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    await expect(
      cliCall('agentCliUpdate.consentSet', { mode: 'auto', expectedRevision: randomUUID() })
    ).rejects.toThrow(/needs a person/)
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      ['agent-cli-update', 'Set how this host installs agent CLI updates to auto.']
    ])
  })

  it("refuses a paired computer's orca CLI", async () => {
    for (const [method, params] of HELD) {
      const response = await dispatch(method, params, {
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
      })
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(/the orca CLI on a paired computer/)
    }
    expect([...reached]).toEqual([])
  })

  it("lets the Orca window's update button, a paired window and a phone go at once", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'desktop' } },
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    ] as const) {
      reached.clear()
      for (const [method, params] of [...HELD, ...OPEN]) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${options.caller.kind}`).toBe(true)
      }
      expect([...reached].sort()).toEqual([...HELD, ...OPEN].map(([name]) => name).sort())
    }
    expect(confirm).not.toHaveBeenCalled()
  })
})
