// BAD-2342: removing a server whose host never answers, while another step still waits for its SSH sign-in.
import '#shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { addManagedOrcadEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { Store } from '../../persistence/loading-store/store'
import { createManagedOrcadActions } from '../../runtime/environments/managed-orcad/managed-orcad-actions'
import { setConnectionManager } from '../../ssh/application/ssh-application-context'
import { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { SshConnectionStore } from '../../ssh/targets/ssh-connection-store'
import {
  setSshConnectionManagerResolver,
  setSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'

/** A host that takes the connection and then says nothing, as one that lost its power does to a tunnel. */
async function silentHost(): Promise<{ port: number; reached: () => number }> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => {
    sockets.forEach((socket) => socket.destroy())
    server.close()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a TCP server's address is an AddressInfo.
  return { port: (server.address() as AddressInfo).port, reached: () => sockets.size }
}

async function setup() {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-gone-server-'))
  const host = await silentHost()
  const store = createSqliteTestStore(Store, { dataFile: join(userDataPath, 'orca-data.json') })
  const connections = new SshConnectionStore(store)
  const manager = new SshConnectionManager({ onStateChange: () => {} })
  setSshTargetRegistryStore(connections)
  setSshConnectionManagerResolver(() => manager)
  setConnectionManager(manager)
  onTestFinished(async () => {
    await manager.disconnectAll()
    setConnectionManager(null)
    setSshConnectionManagerResolver(() => null)
    setSshTargetRegistryStore(null)
    await closeTestStores()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const addServer = async (id: string, localPort: number) => {
    const target = connections.addTarget({
      label: 'build box',
      host: '127.0.0.1',
      port: host.port,
      username: 'nobody',
      orcadFence: { environmentId: id }
    })
    await addManagedOrcadEnvironment(userDataPath, {
      id,
      name: id,
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: `ws://127.0.0.1:${localPort}`,
        deviceToken: `token-${id}`,
        publicKeyB64: Buffer.alloc(32, localPort % 250).toString('base64')
      }),
      orcadDeployment: {
        sshTargetId: target.id,
        sshTargetGeneration: target.generation!,
        localPort,
        remotePort: 6768
      }
    })
    return target
  }
  let defaultServer: string | null = null
  const actions = createManagedOrcadActions({
    getUserDataPath: () => userDataPath,
    getActiveEnvironmentId: () => defaultServer,
    invalidateTransport: () => {},
    clearHostServerNotes: () => {},
    clearHostServerStatus: () => {},
    store
  })
  return {
    host,
    actions,
    connections,
    addServer,
    makeDefault: (id: string) => {
      defaultServer = id
    },
    saved: async () => (await listEnvironments(userDataPath)).map((environment) => environment.id)
  }
}

const settled = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (error: unknown) => String(error)
  )

it('removes the server at once while a status read and a Stop wait for the host', async () => {
  const { host, actions, addServer, connections, saved } = await setup()
  const gone = await addServer('gone', 41_001)
  const kept = await addServer('kept', 41_002)
  const status = settled(actions.status('gone'))
  const stop = settled(actions.stop('gone'))
  await vi.waitFor(() => expect(host.reached()).toBe(1), { timeout: 5_000 })

  await expect(actions.forget('gone')).resolves.toMatchObject({
    outcome: 'forgotten',
    environmentId: 'gone'
  })

  expect(await saved()).toEqual(['kept'])
  expect(await status).toContain('is being removed')
  expect(await stop).toContain('is being removed')
  expect(connections.getTarget(gone.id)?.orcadFence).toBeUndefined()
  expect(connections.getTarget(kept.id)?.orcadFence).toEqual({ environmentId: 'kept' })
})

it('refuses at once to remove the default server, and leaves the step that waits alone', async () => {
  const { host, actions, addServer, makeDefault, saved } = await setup()
  await addServer('gone', 41_001)
  makeDefault('gone')
  let statusEnded = false
  void settled(actions.status('gone')).then(() => {
    statusEnded = true
  })
  await vi.waitFor(() => expect(host.reached()).toBe(1), { timeout: 5_000 })

  await expect(actions.forget('gone')).resolves.toMatchObject({
    outcome: 'refused',
    code: 'orcad_forget_active_environment'
  })

  expect(await saved()).toEqual(['gone'])
  expect(statusEnded).toBe(false)
})
