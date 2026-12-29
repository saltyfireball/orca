// BAD-2209 (FORK.md): the port the first network pairing opened goes back to this computer when the
// last network device is removed. The real RPC server, real sockets and real pairing links.
// Named lifetime so it runs under Node, as the desktop app does (vitest-node-runtime-files.mjs).
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '#shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { requestRuntimePairingOffer } from '../../runtime/rpc/server/pairing/pairing-offer-requests'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { OrcaRuntimeRpcServerOptions } from '../../runtime/rpc/server/runtime-rpc-pairing-types'

const START = Date.parse('2026-05-01T12:00:00Z')
const MINUTE = 60_000
const TEN_MINUTES = 10 * MINUTE
const lanAddress = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry && !entry.internal && entry.family === 'IPv4')?.address

let userDataPath: string
let server: OrcaRuntimeRpcServer
const clients: RemoteRuntimeSharedControlConnection[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-network-port-'))
})
afterEach(async () => {
  clients.splice(0).forEach((client) => client.close())
  await server.stop()
  vi.useRealTimers()
  rmSync(userDataPath, { recursive: true, force: true })
})

async function start(options: Partial<OrcaRuntimeRpcServerOptions> = {}): Promise<void> {
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    ...options
  })
  await server.start()
}

async function offer(reach: 'network' | 'this-computer') {
  const made = await requestRuntimePairingOffer(server, {
    address: '127.0.0.1',
    reach,
    offerTtlMs: TEN_MINUTES
  })
  if (!made.available) {
    throw new Error(made.guidance)
  }
  return { deviceId: made.deviceId, parsed: parsePairingCode(made.pairingUrl)! }
}

async function pair(reach: 'network' | 'this-computer') {
  const { deviceId, parsed } = await offer(reach)
  const client = new RemoteRuntimeSharedControlConnection(pairedRuntimeConnectionFromOffer(parsed))
  clients.push(client)
  expect(await status(client)).toBe(true)
  return { deviceId, client }
}

const status = async (client: RemoteRuntimeSharedControlConnection): Promise<boolean> =>
  (await client.request('status.get', null, 5_000)).ok

function answers(host: string): Promise<boolean> {
  const port = Number(new URL(server.getWebSocketEndpoint()!).port)
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    socket.once('connect', () => resolve(true)).once('error', () => resolve(false))
    socket.once('connect', () => socket.destroy())
  })
}

const listensOn = (host: string): Promise<void> =>
  vi.waitFor(() => expect(server.getBoundWebSocketHost()).toBe(host), 5_000)

describe('the network port after the last network device is removed (BAD-2209)', () => {
  it('answers on this computer only, and drops nothing there', async () => {
    await start()
    const network = await pair('network')
    // Paired after the port opened, so its socket came in through the wide listener.
    const local = await pair('this-computer')
    const port = new URL(server.getWebSocketEndpoint()!).port
    expect(server.getBoundWebSocketHost()).toBe('0.0.0.0')
    vi.setSystemTime(START + 2 * MINUTE)
    let dropped = false
    const connection = server['parts'].transports.findWebSocket()!.transport
    const sockets = [...connection['wsClientIds'].keys()]
    sockets.forEach((ws) => ws.once('close', () => (dropped = true)))

    server.revokeRuntimeAccess(network.deviceId)
    await vi.waitFor(() => expect(dropped).toBe(true), 5_000)
    await listensOn('127.0.0.1')
    expect(new URL(server.getWebSocketEndpoint()!).port).toBe(port)
    expect(connection.resolvedHost).toBe('127.0.0.1')
    expect(await answers('127.0.0.1')).toBe(true)
    if (lanAddress) {
      expect(await answers(lanAddress)).toBe(false)
    }
    expect(sockets.filter((ws) => ws.readyState === ws.OPEN)).toHaveLength(sockets.length - 1)
    expect(await status(local.client)).toBe(true)

    // A new client here signs in, and pairing over the network opens the port again.
    await pair('this-computer')
    await pair('network')
    expect(server.getBoundWebSocketHost()).toBe('0.0.0.0')
  })

  it('stays open for another network device', async () => {
    await start()
    const first = await pair('network')
    await pair('network')
    vi.setSystemTime(START + 2 * MINUTE)
    server.revokeRuntimeAccess(first.deviceId)
    await server['parts'].listener['narrowing']
    expect(server.getBoundWebSocketHost()).toBe('0.0.0.0')
  })

  it('stays open for a link on screen until it ends', async () => {
    await start()
    const paired = await pair('network')
    await offer('network')
    vi.setSystemTime(START + TEN_MINUTES - 50)
    server.revokeRuntimeAccess(paired.deviceId)
    expect(server.getBoundWebSocketHost()).toBe('0.0.0.0')
    expect(server['parts'].listener['narrowing']).toBeNull()
    vi.setSystemTime(START + TEN_MINUTES + 1)
    await listensOn('127.0.0.1')
  })

  it.each([
    ['a --bind address', { pinnedBindHost: '0.0.0.0' }],
    ['orca serve', { exposeNetworkByDefault: true }]
  ])('keeps the address of %s', async (_label, options) => {
    await start(options)
    const paired = await pair('network')
    vi.setSystemTime(START + 2 * MINUTE)
    server.revokeRuntimeAccess(paired.deviceId)
    await server['parts'].listener['narrowing']
    expect(server.getBoundWebSocketHost()).toBe('0.0.0.0')
    expect(server['parts'].listener['narrowTimer']).toBeNull()
  })
})
