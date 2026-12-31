// A paired server is down, another server answers on its address for a while, then it is back
// (BAD-2336). Real servers, real sockets, the real pairing store and the transport that
// `callOrchestrationWorkerServer` uses.
import '#shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '#shared/app-lifecycle/app-environment'
import {
  addEnvironmentFromPairingCode,
  resolveEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import {
  closeRemoteRuntimeRequestConnection,
  getRemoteRuntimeSharedControlDiagnostics,
  retryRemoteRuntimeSharedControlConnectionsNow
} from '../../runtime/environments/connections/runtime-environment-request-connections'
import { createOrchestrationEnvironmentTransport } from '../../runtime/environments/requests/orchestration-environment-transport'

const CALL = 'bots.roster'
// The host's status owner reuses a failed check for this long, however many callers ask.
const SHARED_CHECK_MS = 3_000

let clientData: string
let appEnvironment: AppEnvironment
const cleanups: (() => Promise<void> | void)[] = []

function dataFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'orca-server-return-'))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

beforeEach(() => {
  clientData = dataFolder()
  appEnvironment = getAppEnvironment()
  setAppEnvironment({ ...appEnvironment, getPath: () => clientData })
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  setAppEnvironment(appEnvironment)
})

async function startHost(userDataPath: string, wsPort: number) {
  const received: string[] = []
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort,
    methods: [
      ...STATUS_METHODS,
      defineMethod({
        name: CALL,
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: null,
        handler: () => {
          received.push(CALL)
          return { bots: [] }
        }
      })
    ]
  })
  await server.start()
  cleanups.push(() => server.stop().catch(() => {}))
  return { server, received }
}

async function pairedServer() {
  const hostData = dataFolder()
  const host = await startHost(hostData, 0)
  const offer = host.server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Desk'
  })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const { id } = await addEnvironmentFromPairingCode(clientData, {
    name: 'Paired PC',
    pairingCode: offer.pairingUrl
  })
  cleanups.push(() => closeRemoteRuntimeRequestConnection(id))
  const saved = await resolveEnvironment(clientData, id)
  const port = Number(new URL(saved.endpoints[0].endpoint).port)
  const transport = createOrchestrationEnvironmentTransport()
  const call = (method: string): Promise<string | undefined> =>
    transport.call(id, method, undefined, 5_000, undefined, undefined, {}).then(
      (response) => (response.ok ? 'ok' : response.error.code),
      (error: { code?: string }) => error.code
    )
  return { hostData, stop: () => host.server.stop(), id, port, call }
}

function clock() {
  let ahead = 0
  const now = Date.now
  vi.spyOn(Date, 'now').mockImplementation(() => now() + ahead)
  return { advance: (ms: number) => void (ahead += ms) }
}

it('answers its own calls as soon as it has reconnected to the server another one stood in for', async () => {
  const { hostData, stop, id, port, call } = await pairedServer()
  const connected = () =>
    vi.waitFor(() => expect(getRemoteRuntimeSharedControlDiagnostics(id)?.state).toBe('ready'), {
      timeout: 10_000,
      interval: 5
    })
  expect([await call('status.get'), await call(CALL)]).toEqual(['ok', 'ok'])
  await connected()

  await stop()
  const other = await startHost(dataFolder(), port)
  expect(await call('status.get')).toBe('invalid_runtime_response')
  expect(await call(CALL)).toBe('invalid_runtime_response')
  expect(other.received).toEqual([])
  await other.server.stop()

  await startHost(hostData, port)
  retryRemoteRuntimeSharedControlConnectionsNow()
  await connected()
  const answers = [await call('status.get')]
  for (let i = 0; i < 3; i++) {
    answers.push(await call(CALL))
  }
  expect(answers).toEqual(['ok', 'ok', 'ok', 'ok'])
}, 30_000)

it('refuses another identity on every call, and reaches the paired server once that is back', async () => {
  const { hostData, stop, port, call } = await pairedServer()
  const time = clock()
  await stop()
  const other = await startHost(dataFolder(), port)
  for (let i = 0; i < 3; i++) {
    expect(await call(CALL)).toBe('invalid_runtime_response')
    time.advance(SHARED_CHECK_MS)
  }
  expect(other.received).toEqual([])
  await other.server.stop()

  await startHost(hostData, port)
  expect(await call(CALL)).toBe('ok')
}, 30_000)

it('tries a server that waits for its next attempt at once when a call needs it', async () => {
  const { hostData, stop, port, call } = await pairedServer()
  const time = clock()
  await stop()
  expect(await call(CALL)).toBe('remote_runtime_unavailable')
  time.advance(SHARED_CHECK_MS)
  // The second failure puts the next attempt twice as far away.
  expect(await call(CALL)).toBe('remote_runtime_unavailable')

  await startHost(hostData, port)
  time.advance(SHARED_CHECK_MS)
  expect(await call(CALL)).toBe('ok')
}, 30_000)
