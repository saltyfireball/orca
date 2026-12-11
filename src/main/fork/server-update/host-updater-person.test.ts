// BAD-1735: upstream's updater.check (a target release included), updater.download and
// updater.install, which no orca command calls, wait for a person when the orca CLI calls them (an
// agent speaking the RPC by hand, on this host or over a device's pairing); a host with no window,
// as a server is, refuses. The app's window, a paired window (the update card) and a phone (Restart
// Orca) go at once. Through the runtime socket with the owner's token, the RPC admission and the
// real updater methods; the updater behind them is a stand-in that records what reached it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { UPDATER_METHODS } from '../../runtime/rpc/methods/updater/updater'
import { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { RuntimeClient } from '../../../cli/runtime/client'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import type { RemoteServerUpdaterSnapshot } from '../../../shared/remote-runtime/host-catalog/remote-server-update'

const HELD: [string, unknown][] = [
  ['updater.check', { targetTag: 'v1.0.1', includePrerelease: true }],
  ['updater.download', undefined],
  ['updater.install', { expectedVersion: '1.0.1' }]
]

let rpcDir: string
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer
let reached: string[]

const snapshot = (runtimeId: string): RemoteServerUpdaterSnapshot => ({
  appVersion: '1.0.2',
  runtimeId,
  support: { installMode: 'interactive', automatic: true, reason: 'available' },
  status: { state: 'idle' }
})

beforeEach(async () => {
  rpcDir = mkdtempSync(join(tmpdir(), 'orca-host-updater-person-'))
  runtime = new OrcaRuntimeService()
  reached = []
  configureRemoteServerUpdater(
    {
      getSnapshot: (id) => snapshot(id),
      check: (id, options) => {
        reached.push(`check ${options?.targetTag ?? 'newest'}`)
        return snapshot(id)
      },
      download: (id) => {
        reached.push('download')
        return snapshot(id)
      },
      install: (id, options) => {
        reached.push(`install ${options?.expectedVersion ?? ''}`)
        return { accepted: true, fromVersion: '1.0.2', targetVersion: '1.0.1', runtimeId: id }
      }
    },
    'interactive'
  )
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...UPDATER_METHODS],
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
  new RpcDispatcher({ runtime, methods: UPDATER_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )

describe("an agent's updater.check, download and install need a person (BAD-1735)", () => {
  it('refuses the orca CLI on a host with no window (a server), and reaches no updater', async () => {
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(
        /installing a build of Orca on this host.* needs a person, and the orca CLI on this host, calling the updater RPC directly asked\. This host has no Orca window/
      )
    }
    expect(reached).toEqual([])
  })

  it('asks in the app per method, naming the release, and goes only after Allow', async () => {
    const asks: PairingPersonAsk[] = []
    let allow = false
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return allow
    })
    for (const [method, params] of HELD) {
      await expect(cliCall(method, params), method).rejects.toThrow(/needs a person/)
    }
    expect(reached).toEqual([])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      [
        'host-update',
        'Check for an update to install on this host: release v1.0.1, prereleases included (updater.check).'
      ],
      ['host-update', 'Download the update found on this host (updater.download).'],
      [
        'host-update',
        'Install the downloaded update on this host, version 1.0.1, and restart it (updater.install).'
      ]
    ])
    allow = true
    for (const [method, params] of HELD) {
      await cliCall(method, params)
    }
    expect(reached).toEqual(['check v1.0.1', 'download', 'install 1.0.1'])
  })

  it('asks for a check with no target too, and leaves the status reads open', async () => {
    await expect(cliCall('updater.check', {}), 'check').rejects.toThrow(/needs a person/)
    await expect(cliCall('updater.getStatus', null)).resolves.toMatchObject({
      result: { appVersion: '1.0.2' }
    })
    await expect(cliCall('updater.restartImpact', null)).resolves.toBeTruthy()
    expect(reached).toEqual([])
  })

  it("refuses a paired computer's orca CLI", async () => {
    for (const [method, params] of HELD) {
      const response = await dispatch(method, params, {
        caller: { kind: 'paired-device', deviceId: 'device-1', agent: true }
      })
      expect(response.ok, method).toBe(false)
      expect(JSON.stringify(response), method).toMatch(/the orca CLI on a paired computer/)
    }
    expect(reached).toEqual([])
  })

  it('lets the Orca window, a paired window and a phone go at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    for (const options of [
      { caller: { kind: 'desktop' } },
      { caller: { kind: 'paired-device', deviceId: 'window-1' }, clientKind: 'runtime' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    ] as const) {
      for (const [method, params] of HELD) {
        const response = await dispatch(method, params, options)
        expect(response.ok, `${method} ${options.caller.kind}`).toBe(true)
      }
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(reached).toHaveLength(9)
  })
})
