// BAD-1652: the approvals file is written off the main thread. Through the real approval service
// and store on a temporary data folder: an approval answers only once it is on disk, and one whose
// write never landed (the app died first) approves nobody after a restart.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import { holdForkSecureWritesForTests } from '../secure-write/fork-secure-write'
import {
  approveForkDevice,
  attachForkDeviceApproval,
  forkDeviceApprovalWait
} from './device-approval-service'

const laptop: DeviceEntry = {
  deviceId: 'laptop',
  name: 'Work laptop',
  scope: 'runtime',
  pairedAt: 1,
  lastSeenAt: 1
}
const tablet: DeviceEntry = {
  deviceId: 'tablet',
  name: 'Kitchen tablet',
  scope: 'runtime',
  pairedAt: 2,
  lastSeenAt: 0
}

let dir = ''

type ApprovalServer = Parameters<typeof attachForkDeviceApproval>[0]

/** A start of the app on the data folder, approval on: the store reads the approvals file. */
function start(): ApprovalServer {
  // A new process: nothing of the last one's writes is still on its way.
  holdForkSecureWritesForTests(null)
  const devices = [laptop, tablet]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approval service reads only getDevice and listDevices.
  const registry = {
    getDevice: (id: string) => devices.find((entry) => entry.deviceId === id) ?? null,
    listDevices: () => devices
  } as unknown as DeviceRegistry
  const server = {
    getDeviceRegistry: () => registry,
    revokeMobileDevice: async () => ({ revoked: true }),
    revokeRuntimeAccess: () => true
  }
  attachForkDeviceApproval(server, {
    userDataPath: dir,
    runtime: {
      parts: {
        host: { requireStore: () => ({ getSettings: () => ({ forkDeviceApproval: true }) }) }
      }
    }
  })
  return server
}

/** Holds every later write until `settle`; a write that does not land is the app dying, so no
 *  later write of this process lands either. */
function holdWrites(): { writes: () => number; settle: (lands: boolean) => void } {
  let count = 0
  let settle: (lands: boolean) => void = () => {}
  const write = new Promise<void>((resolve, reject) => {
    settle = (lands) => (lands ? resolve() : reject(new Error('the app died first')))
  })
  holdForkSecureWritesForTests(async () => {
    count += 1
    await write
  })
  return {
    writes: () => count,
    settle: (lands) => {
      settle(lands)
      if (lands) {
        holdForkSecureWritesForTests(null)
      }
    }
  }
}

/** Until the approvals file holds `text`: the writes made so far have landed. */
async function onDisk(text: string): Promise<void> {
  const file = join(dir, 'fork-device-approvals.json')
  await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, 'utf8')).toContain(text))
}

/** The tablet signs in after the laptop was recorded as already paired: it waits for approval. */
async function tabletWaits(server: ApprovalServer): Promise<string> {
  expect(forkDeviceApprovalWait(server, laptop, 'worktree.list')).toBeNull()
  tablet.lastSeenAt = 5
  const refusal = forkDeviceApprovalWait(server, tablet, 'terminal.create')
  const code = /approval code is ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(refusal ?? '')?.[1]
  expect(code).toBeDefined()
  return code!
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'device-approval-writes-'))
  tablet.lastSeenAt = 0
})

afterEach(() => {
  holdForkSecureWritesForTests(null)
  rmSync(dir, { recursive: true, force: true })
})

it('answers an approval once it is on disk, and a restart keeps it', async () => {
  const server = start()
  const code = await tabletWaits(server)
  await onDisk(code)
  const hold = holdWrites()
  let answered = false
  const approving = approveForkDevice(code).then(() => (answered = true))
  await vi.waitFor(() => expect(hold.writes()).toBeGreaterThan(0))
  expect(answered).toBe(false)
  hold.settle(true)
  await approving
  const again = start()
  expect(forkDeviceApprovalWait(again, tablet, 'terminal.create')).toBeNull()
})

it('fails an approval whose write never landed, and the device waits again after a restart', async () => {
  const server = start()
  const code = await tabletWaits(server)
  await onDisk(code)
  const hold = holdWrites()
  const approving = approveForkDevice(code).then(
    () => 'answered',
    (error: Error) => error.message
  )
  await vi.waitFor(() => expect(hold.writes()).toBeGreaterThan(0))
  hold.settle(false)
  expect(await approving).toMatch(/could not be saved/)
  const again = start()
  expect(forkDeviceApprovalWait(again, tablet, 'terminal.create')).toMatch(/waiting for approval/)
})
