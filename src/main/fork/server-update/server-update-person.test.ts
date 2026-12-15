// BAD-1683: which build a server runs is the owner's choice. `orca servers update` and `rollback`
// (any server, any version, a downgrade allowed) and a server's own fork.serverUpdate.apply and
// rollback, asked by an agent, wait for a person and start nothing until then. Through the real CLI
// handlers, the runtime socket with the host's owner token, the RPC admission and the fork methods;
// only the updater and the run starter behind them are recorded instead of downloading anything.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '1.4.300',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

const started = vi.hoisted(() => [] as string[])
vi.mock('./server-update-live', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  liveForkServerUpdater: () => ({
    status: async () => null,
    apply: async (_settings: unknown, params: { version: string }) => {
      started.push(`apply ${params.version}`)
      return { current: true }
    },
    rollback: async () => {
      started.push('rollback')
      return { current: true }
    }
  })
}))
vi.mock('./servers-live', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  liveForkServersRuns: () => ({
    start: async (request: { kind: string; servers?: string[] }, version: string) => {
      started.push(`${request.kind} ${request.servers?.join(',') ?? 'all'} ${version}`.trim())
      return { runId: 'run-1', targetVersion: version, done: true, rows: [] }
    },
    get: () => null
  })
}))

import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_SERVER_UPDATE_METHODS } from '../../runtime/rpc/methods/fork/fork-server-update'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_SERVERS_HANDLERS } from '../../../cli/fork/servers-handlers'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'

let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-server-update-person-'))
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...FORK_SERVER_UPDATE_METHODS],
    userDataPath: paths.userData,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  started.length = 0
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  rmSync(paths.userData, { recursive: true, force: true })
  paths.userData = ''
})

const cli = (flags: [string, string | boolean][]) => ({
  client: new RuntimeClient(paths.userData, 10_000, null, null),
  flags: new Map<string, string | boolean>(flags),
  cwd: paths.userData,
  json: true
})
const updateAll = () =>
  FORK_SERVERS_HANDLERS['servers update']!(
    cli([
      ['all', true],
      ['version', '1.4.200'],
      ['allow-downgrade', true],
      ['now', true]
    ])
  )
const updateOne = () => FORK_SERVERS_HANDLERS['servers update']!(cli([['server', 'build-box']]))
const rollbackOne = () => FORK_SERVERS_HANDLERS['servers rollback']!(cli([['server', 'build-box']]))

const dispatch = (
  method: string,
  params: Record<string, unknown>,
  options: Parameters<RpcDispatcher['dispatch']>[1]
) =>
  new RpcDispatcher({ runtime, methods: FORK_SERVER_UPDATE_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params },
    options
  )
const APPLY = { version: '1.4.200', allowDowngrade: true }

describe('orca servers update and rollback need a person (BAD-1683)', () => {
  it("refuses an agent's update and rollback on a host with no window, and starts nothing", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    await expect(updateAll()).rejects.toThrow(
      /installing a build of Orca on a server, or rolling one back \(which build it runs\) needs a person, and an agent \(its shell has CLAUDECODE set\) asked/
    )
    await expect(updateOne()).rejects.toThrow(/needs a person/)
    await expect(rollbackOne()).rejects.toThrow(/needs a person/)
    expect(started).toEqual([])
  })

  it('asks with the servers and the version, and starts once the person allows it', async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return asks.length > 1
    })
    await expect(updateAll()).rejects.toThrow(/needs a person/)
    expect(started).toEqual([])
    await updateAll()
    await rollbackOne()
    expect(started).toEqual(['update all 1.4.200', 'rollback build-box'])
    expect(asks.map((ask) => ask.action)).toEqual(Array(3).fill('server-update'))
    expect(asks[0]!.detail).toBe(
      'Every paired server: version 1.4.200, older than the running one allowed, without waiting for running turns (orca servers update).'
    )
    expect(asks[2]!.detail).toBe('Server build-box: its previous build (orca servers rollback).')
  })

  it("updates and rolls back at once from a person's own terminal", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await updateAll()
    await updateOne()
    await rollbackOne()
    expect(started).toEqual([
      'update all 1.4.200',
      'update build-box 1.4.300',
      'rollback build-box'
    ])
    expect(confirm).not.toHaveBeenCalled()
  })

  it('updates at once from the window and a phone', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const window = await dispatch(
      'fork.servers.update',
      { servers: ['build-box'] },
      { caller: { kind: 'desktop' } }
    )
    expect(window.ok).toBe(true)
    const phone = await dispatch(
      'fork.servers.rollback',
      { server: 'build-box' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    )
    expect(phone.ok).toBe(true)
    expect(started).toEqual(['update build-box 1.4.300', 'rollback build-box'])
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe("a server's own fork.serverUpdate.apply and rollback need a person (BAD-1683)", () => {
  it("refuses an agent's apply and rollback, from this host's shell or a paired computer", async () => {
    for (const method of ['fork.serverUpdate.apply', 'fork.serverUpdate.rollback']) {
      const local = await dispatch(
        method,
        { ...APPLY, callerAgentMarker: 'CLAUDECODE' },
        { caller: { kind: 'local-cli' } }
      )
      expect(JSON.stringify(local)).toMatch(/which build it runs\) needs a person/)
      const paired = await dispatch(
        method,
        { ...APPLY, callerAgentMarker: 'CLAUDECODE' },
        { caller: { kind: 'paired-device', deviceId: 'desktop-1', agent: true } }
      )
      expect(paired.ok).toBe(false)
      expect(JSON.stringify(paired)).toMatch(/an agent on a paired computer/)
    }
    expect(started).toEqual([])
  })

  it('asks with the version, and applies once the person allows it', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    const response = await dispatch(
      'fork.serverUpdate.apply',
      { ...APPLY, callerAgentMarker: 'CLAUDECODE' },
      { caller: { kind: 'local-cli' } }
    )
    expect(response.ok).toBe(true)
    expect(started).toEqual(['apply 1.4.200'])
    expect(asks.map((ask) => [ask.action, ask.detail])).toEqual([
      [
        'server-update',
        'This server: version 1.4.200, older than the running one allowed (fork.serverUpdate.apply).'
      ]
    ])
  })

  it("applies and rolls back at once for a paired desktop's own update run", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    // The desktop's fleet run calls with no caller report, over its pairing, on the desktop's
    // request connection, which sends the desktop window's claims (BAD-1824: not a bare client).
    const transport = {
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES]
    }
    expect((await dispatch('fork.serverUpdate.apply', APPLY, transport)).ok).toBe(true)
    expect((await dispatch('fork.serverUpdate.rollback', {}, transport)).ok).toBe(true)
    expect(started).toEqual(['apply 1.4.200', 'rollback'])
    expect(confirm).not.toHaveBeenCalled()
  })
})
