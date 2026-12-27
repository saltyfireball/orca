// Device approval (SLRM-2271) through a real RPC server, pairing offer and encrypted client: the
// request path asks the approval gate, which is attached to the server but looked up by runtime.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { FORK_DEVICE_APPROVAL_PENDING_CODE } from '../../../shared/fork/device-approval'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { approveForkDevice, listForkPairedDevices } from './device-approval-service'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it('refuses a paired device over its socket until a person approves it', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'fork-approval-socket-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: STATUS_METHODS
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(userDataPath, { recursive: true, force: true })
  })
  // The list's first read trusts what is paired already; this device comes after it.
  expect(listForkPairedDevices().devices).toEqual([])
  const offer = server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Test laptop'
  })
  if (!offer.available) {
    throw new Error('direct pairing unavailable')
  }
  const client = new RemoteRuntimeSharedControlConnection(
    pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
  )
  cleanups.push(() => client.close())

  const codeOf = async () => {
    const reply = await client.request('repo.list', {}, 5_000)
    return reply.ok ? 'ok' : reply.error.code
  }
  expect(await codeOf()).toBe(FORK_DEVICE_APPROVAL_PENDING_CODE)
  const waiting = listForkPairedDevices().devices.find((device) => device.status === 'waiting')
  await approveForkDevice(waiting!.code!)
  // This server registers only the status methods, so an admitted call is an unknown one.
  expect(await codeOf()).toBe('method_not_found')
})
