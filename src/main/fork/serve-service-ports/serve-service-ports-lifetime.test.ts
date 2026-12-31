// BAD-2335 (FORK.md "A taken port does not stop an always-on server"): a window with its own data
// folder leaves the port of an installed `orca serve` service alone. The real RPC server and real
// sockets on throwaway ports, with a real unit file in a throwaway home.
// Named lifetime so it runs under Node, as the desktop app does (vitest-node-runtime-files.mjs).
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SERVE_PORT_TAKEN_EXIT_CODE } from '#shared/fork/serve-port-taken'
import { renderServeService } from '../../../cli/runtime/serve/supervision/serve-service-unit'
import { resolveOrcadExitCode } from '../../orcad/serve-startup/orcad-exit-code'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { requestRuntimePairingOffer } from '../../runtime/rpc/server/pairing/pairing-offer-requests'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { OrcaRuntimeRpcServerOptions } from '../../runtime/rpc/server/runtime-rpc-pairing-types'
import { forkServeServicePorts } from './serve-service-ports'

let home: string
let port: number
let window: OrcaRuntimeRpcServer | null = null
let service: Server | null = null

async function listenAt(at: number, host: string): Promise<Server> {
  const server = createServer().listen(at, host)
  await once(server, 'listening')
  return server
}

const close = (server: Server): Promise<unknown> => new Promise((done) => server.close(done))

function installService(folder: string, servicePort: number | null): string {
  const { unitPath, content } = renderServeService({
    platform: process.platform,
    homeDir: home,
    systemdUnitDir: join(home, '.config', 'systemd', 'user'),
    command: '/opt/example/bin/orca-ide',
    userDataPath: join(home, folder),
    defaultUserDataPath: join(home, 'service data'),
    path: '/usr/bin',
    port: servicePort === null ? null : String(servicePort)
  })
  mkdirSync(dirname(unitPath), { recursive: true })
  writeFileSync(unitPath, content)
  return unitPath
}

async function startWindow(options: Partial<OrcaRuntimeRpcServerOptions> = {}): Promise<number> {
  window = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath: join(home, 'window data'),
    enableWebSocket: true,
    wsPort: port,
    ...options
  })
  await window.start()
  return windowPort()
}

const windowPort = (): number => Number(new URL(window!.getWebSocketEndpoint()!).port)

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'orca-service-ports-'))
  mkdirSync(join(home, 'window data'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', '')
  const free = await listenAt(0, '127.0.0.1')
  const address = free.address()
  port = typeof address === 'object' && address ? address.port : 0
  await close(free)
})

afterEach(async () => {
  await window?.stop()
  window = null
  if (service) {
    await close(service)
  }
  service = null
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('the port of an installed serve service', () => {
  it('is left alone while the service is down, and a window finds its own port again', async () => {
    expect(await startWindow()).toBe(port)
    await window!.stop()

    installService('service data', port)
    const own = await startWindow()
    expect(own).not.toBe(port)
    await window!.stop()
    expect(await startWindow()).toBe(own)
  })

  // macOS gives a new Mac no 127.0.0.2.
  it.skipIf(process.platform !== 'linux')(
    'is left alone while the service has it on one other address',
    async () => {
      installService('service data', port)
      service = await listenAt(port, '127.0.0.2')
      expect(await startWindow()).not.toBe(port)
    }
  )

  it('is given up when pairing opens the window to the network later', async () => {
    expect(await startWindow()).toBe(port)
    installService('service data', port)
    const offer = await requestRuntimePairingOffer(window!, {
      address: '127.0.0.1',
      reach: 'network'
    })
    expect(offer.available).toBe(true)
    expect(window!.getBoundWebSocketHost()).toBe('0.0.0.0')
    expect(windowPort()).not.toBe(port)
    service = await listenAt(port, '0.0.0.0')
  })

  it('still goes to the service itself, and to a server given that --port', async () => {
    installService('window data', port)
    expect(await startWindow()).toBe(port)
    await window!.stop()
    installService('service data', port)
    expect(await startWindow({ preferPinnedWsPort: true, requirePinnedWsPort: true })).toBe(port)
  })

  it('counts a drop-in, and the default port only for a caller that gives one', async () => {
    const unitPath = installService('service data', null)
    const read = (defaultPort: number | null) =>
      forkServeServicePorts({ userDataPath: join(home, 'window data'), defaultPort })
    expect([...(await read(4_100))]).toEqual([4_100])
    expect([...(await read(null))]).toEqual([])
    if (process.platform === 'linux') {
      mkdirSync(`${unitPath}.d`)
      writeFileSync(
        join(`${unitPath}.d`, 'override.conf'),
        '[Service]\nExecStart=\nExecStart=/opt/example/bin/orca-ide serve --supervise --port 4200\n'
      )
      expect([...(await read(null))]).toEqual([4_200])
    }
  })
})

it('a server whose --port is taken ends with the code its supervisor waits on', async () => {
  service = await listenAt(port, '0.0.0.0')
  const error = await startWindow({
    exposeNetworkByDefault: true,
    preferPinnedWsPort: true,
    requirePinnedWsPort: true
  }).catch((reason: unknown) => reason)
  window = null
  expect(resolveOrcadExitCode(error)).toBe(SERVE_PORT_TAKEN_EXIT_CODE)
})
