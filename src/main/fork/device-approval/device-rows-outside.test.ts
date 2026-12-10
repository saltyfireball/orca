// BAD-1579: a row written into orca-devices.json from outside the app waits for a person before it
// is a paired device, and a row removed from outside stays removed and raises a notice naming it.
// Through the real device registry in a temporary data folder, its disk merge, and the approval
// gate every paired device's request passes; only the desktop notifier is a recorder.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  BOT_SHARE_DEVICES_FILENAME,
  DEVICE_REGISTRY_FILENAME,
  MOBILE_PAIRING_USERDATA_FILES
} from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import {
  DEVICE_ROWS_RECORD_FILE,
  PAIRING_FILES,
  ROWS_RECORD_PLAIN_KEY_FILE
} from '../../../shared/fork/pairing-files'
import { RuntimeMobileNotificationController } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import { DEVICE_APPROVALS_FILE } from './device-approval-store'
import { OWNER_DEVICES_FILE } from './owner-device-marks'
import { hashPairingToken } from '../../runtime/rpc/server/pairing/device-token-hash'
import { setIdleRecoveryDesktopNotifier } from '../idle-recovery/idle-recovery-notify'
import { resetForkRowsRecordKeysForTests } from './rows-record-key'
import {
  approveForkDevice,
  attachForkDeviceApproval,
  denyForkDevice,
  forkDeviceApprovalWait,
  listForkPairedDevices
} from './device-approval-service'

const OUTSIDE_TOKEN = 'outside-token-0123456789'
let dir: string
let notices: { title: string; body: string }[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-device-rows-'))
  notices = []
  setIdleRecoveryDesktopNotifier((title, body) => {
    notices.push({ title, body })
  })
  vi.useFakeTimers({ toFake: ['performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  setIdleRecoveryDesktopNotifier(null)
  rmSync(dir, { recursive: true, force: true })
})

const file = () => join(dir, DEVICE_REGISTRY_FILENAME)
const rows = (): { deviceId: string; name: string }[] => JSON.parse(readFileSync(file(), 'utf8'))

/** What a script or an agent does: write the file without the app. */
function editOutside(change: (current: Record<string, unknown>[]) => Record<string, unknown>[]) {
  writeFileSync(file(), JSON.stringify(change(rows())))
  vi.advanceTimersByTime(1_100)
}

const outsideRow = {
  deviceId: 'outside-row-1',
  name: 'Stranger laptop',
  scope: 'runtime',
  tokenHash: hashPairingToken(OUTSIDE_TOKEN),
  pairedAt: 1,
  lastSeenAt: 0
}

function app(settings = { forkDeviceApproval: false }) {
  // Each call is a start of the app: the records' key is read again.
  resetForkRowsRecordKeysForTests()
  const registry = new DeviceRegistry(dir)
  const server = {
    getDeviceRegistry: () => registry,
    revokeMobileDevice: async (id: string) => registry.removeDevice(id),
    revokeRuntimeAccess: (id: string) => registry.removeDevice(id)
  }
  attachForkDeviceApproval(server, {
    userDataPath: dir,
    runtime: { requireStore: () => ({ getSettings: () => settings }) }
  })
  return { registry, server }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

describe('orca-devices.json written from outside the app (BAD-1579)', () => {
  it('holds a row that appeared on disk until a person approves it, with approval off', async () => {
    const { registry, server } = app()
    const laptop = registry.addDevice('Owner laptop', 'runtime')
    registry.updateLastSeen(laptop.deviceId)
    expect(forkDeviceApprovalWait(server, laptop, 'worktree.list')).toBeNull()

    editOutside((current) => [...current, outsideRow])
    const device = registry.validateToken(OUTSIDE_TOKEN)
    expect(device?.deviceId).toBe(outsideRow.deviceId)
    const refusal = forkDeviceApprovalWait(server, device!, 'worktree.list')
    expect(refusal).toMatch(/added to the device file from outside the app/)
    // A held row may still finish its pairing, and nothing else.
    expect(forkDeviceApprovalWait(server, device!, 'status.get')).toBeNull()
    const code = /approval code is ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(refusal ?? '')?.[1]
    expect(
      listForkPairedDevices().devices.find((d) => d.deviceId === outsideRow.deviceId)
    ).toMatchObject({ status: 'waiting', code })
    await flush()
    expect(notices.map((notice) => notice.body)).toEqual([
      expect.stringContaining('Stranger laptop')
    ])

    approveForkDevice(code!)
    expect(
      forkDeviceApprovalWait(server, registry.validateToken(OUTSIDE_TOKEN)!, 'worktree.list')
    ).toBeNull()
    expect(forkDeviceApprovalWait(server, laptop, 'worktree.list')).toBeNull()
  })

  it('holds a row a save merges in before the next check of the file', () => {
    const { registry, server } = app()
    const laptop = registry.addDevice('Owner laptop', 'runtime')
    registry.updateLastSeen(laptop.deviceId)
    writeFileSync(file(), JSON.stringify([...rows(), outsideRow]))
    registry.addDevice('Second desktop', 'runtime')
    const stranger = registry.validateToken(OUTSIDE_TOKEN)!
    expect(forkDeviceApprovalWait(server, stranger, 'worktree.list')).toMatch(/from outside/)
  })

  it('keeps a removal made on disk, and names the device in a notice', async () => {
    const { registry } = app()
    const phone = registry.addDevice('Owner phone', 'mobile')
    registry.updateLastSeen(phone.deviceId)
    editOutside((current) => current.filter((row) => row.deviceId !== phone.deviceId))

    expect(registry.validateToken(phone.token)).toBeNull()
    registry.addDevice('Next desktop', 'runtime')
    expect(rows().map((row) => row.name)).toEqual(['Next desktop'])
    await flush()
    expect(notices.map((notice) => notice.body)).toEqual([expect.stringContaining('Owner phone')])
  })

  it('holds a row added while the app was not running, and one whose credential was swapped', () => {
    const first = app()
    const laptop = first.registry.addDevice('Owner laptop', 'runtime')
    first.registry.updateLastSeen(laptop.deviceId)
    writeFileSync(
      file(),
      JSON.stringify([
        ...rows().map((row) =>
          row.deviceId === laptop.deviceId
            ? { ...row, tokenHash: hashPairingToken('swapped') }
            : row
        ),
        outsideRow
      ])
    )

    const { registry, server } = app()
    const stranger = registry.validateToken(OUTSIDE_TOKEN)!
    expect(forkDeviceApprovalWait(server, stranger, 'worktree.list')).toMatch(/from outside/)
    const swapped = registry.validateToken('swapped')!
    expect(forkDeviceApprovalWait(server, swapped, 'worktree.list')).toMatch(/from outside/)
  })

  it('holds a row written before the second start of a host that had no devices yet', () => {
    app()
    writeFileSync(file(), JSON.stringify([outsideRow]))
    const { registry, server } = app()
    const stranger = registry.validateToken(OUTSIDE_TOKEN)!
    expect(forkDeviceApprovalWait(server, stranger, 'worktree.list')).toMatch(/from outside/)
  })

  it('lets a person deny a held row, which removes it', async () => {
    const { registry, server } = app()
    const laptop = registry.addDevice('Owner laptop', 'runtime')
    registry.updateLastSeen(laptop.deviceId)
    editOutside((current) => [...current, outsideRow])
    forkDeviceApprovalWait(server, registry.validateToken(OUTSIDE_TOKEN)!, 'worktree.list')

    await denyForkDevice(outsideRow.deviceId)
    expect(rows().map((row) => row.deviceId)).toEqual([laptop.deviceId])
    expect(registry.validateToken(OUTSIDE_TOKEN)).toBeNull()
  })

  it('does not hold rows the app itself writes, across a restart', () => {
    // The first start with no devices yet: the record is made then, not on a later start.
    app()
    const first = app()
    const laptop = first.registry.addDevice('Owner laptop', 'runtime')
    first.registry.updateLastSeen(laptop.deviceId)
    const { registry, server } = app()
    expect(
      forkDeviceApprovalWait(server, registry.getDevice(laptop.deviceId)!, 'worktree.list')
    ).toBeNull()
    expect(notices).toEqual([])
  })
})

it('the command guard names the files the host keeps its paired devices in', () => {
  for (const name of [
    ...MOBILE_PAIRING_USERDATA_FILES,
    BOT_SHARE_DEVICES_FILENAME,
    DEVICE_APPROVALS_FILE,
    OWNER_DEVICES_FILE
  ]) {
    expect(PAIRING_FILES).toContain(name)
  }
})

// BAD-1676: the record is keyed, so a script cannot vouch for its own row, and no record vouches
// for nobody.
/** A row's record entry as it was before the key: the sha256 of what lets it in. */
function unkeyed(row: Record<string, unknown>): string {
  const fields = [
    row.deviceId,
    row.scope,
    row.tokenHash ?? null,
    row.exchangeTokenHash ?? null,
    row.credentialKind ?? null,
    row.devicePublicKeyB64 ?? null,
    row.grants ?? [],
    row.parentDeviceId ?? null,
    row.forkedFrom ?? null,
    row.callerFingerprint ?? null
  ]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

/** The record as a build before the key wrote it, for the rows on disk named in `ids`. */
function writeUnkeyedRecord(ids: readonly string[]): void {
  const entries = rows()
    .filter((row) => ids.includes(row.deviceId))
    .map((row) => [row.deviceId, { name: row.name, fingerprint: unkeyed(row) }])
  writeFileSync(
    join(dir, DEVICE_ROWS_RECORD_FILE),
    JSON.stringify({ version: 1, rows: Object.fromEntries(entries) })
  )
}

describe('the record of device rows is keyed (BAD-1676)', () => {
  it('holds a row whose record entry was rewritten from outside', () => {
    const first = app()
    const laptop = first.registry.addDevice('Owner laptop', 'runtime')
    first.registry.updateLastSeen(laptop.deviceId)
    writeFileSync(file(), JSON.stringify([...rows(), outsideRow]))
    // What a script does: add the row's entry to the record, as the app would have before.
    const recordPath = join(dir, DEVICE_ROWS_RECORD_FILE)
    const record = JSON.parse(readFileSync(recordPath, 'utf8')) as {
      rows: Record<string, unknown>
    }
    record.rows[outsideRow.deviceId] = { name: outsideRow.name, fingerprint: unkeyed(outsideRow) }
    writeFileSync(recordPath, JSON.stringify(record))

    const { registry, server } = app()
    const stranger = registry.validateToken(OUTSIDE_TOKEN)!
    expect(forkDeviceApprovalWait(server, stranger, 'worktree.list')).toMatch(/from outside/)
    const own = registry.getDevice(laptop.deviceId)!
    expect(forkDeviceApprovalWait(server, own, 'worktree.list')).toBeNull()
  })

  it('holds every row when the record was removed, and tells the owner', async () => {
    const first = app()
    const laptop = first.registry.addDevice('Owner laptop', 'runtime')
    first.registry.updateLastSeen(laptop.deviceId)
    writeFileSync(file(), JSON.stringify([...rows(), outsideRow]))
    rmSync(join(dir, DEVICE_ROWS_RECORD_FILE))

    const { registry, server } = app()
    const stranger = registry.validateToken(OUTSIDE_TOKEN)!
    expect(forkDeviceApprovalWait(server, stranger, 'worktree.list')).toMatch(/from outside/)
    const own = registry.getDevice(laptop.deviceId)!
    expect(forkDeviceApprovalWait(server, own, 'worktree.list')).toMatch(/from outside/)
    await flush()
    expect(notices.map((notice) => notice.body)).toEqual([
      expect.stringMatching(/record .* was missing.*Owner laptop.*Stranger laptop/)
    ])
  })

  it('adopts the rows the unkeyed record vouched for once, on the first start with the key, and says so', async () => {
    const first = app()
    const laptop = first.registry.addDevice('Owner laptop', 'runtime')
    first.registry.updateLastSeen(laptop.deviceId)
    writeFileSync(file(), JSON.stringify([...rows(), outsideRow]))
    // The data folder as the build before the key left it: an unkeyed record and no key.
    writeUnkeyedRecord([laptop.deviceId])
    rmSync(join(dir, ROWS_RECORD_PLAIN_KEY_FILE))
    notices = []

    const { registry, server } = app()
    expect(
      forkDeviceApprovalWait(server, registry.getDevice(laptop.deviceId)!, 'worktree.list')
    ).toBeNull()
    expect(
      forkDeviceApprovalWait(server, registry.validateToken(OUTSIDE_TOKEN)!, 'worktree.list')
    ).toMatch(/from outside/)
    await flush()
    expect(notices.map((notice) => notice.body)).toEqual([
      expect.stringContaining('Stranger laptop'),
      expect.stringMatching(/now signed with a key.*Owner laptop/)
    ])
    expect(JSON.parse(readFileSync(join(dir, DEVICE_ROWS_RECORD_FILE), 'utf8'))).toMatchObject({
      version: 2
    })

    // Once: the next start reads the keyed record, and an unkeyed one written now vouches for none.
    const again = app()
    expect(
      forkDeviceApprovalWait(
        again.server,
        again.registry.getDevice(laptop.deviceId)!,
        'worktree.list'
      )
    ).toBeNull()
    writeUnkeyedRecord([laptop.deviceId, outsideRow.deviceId])
    const downgraded = app()
    expect(
      forkDeviceApprovalWait(
        downgraded.server,
        downgraded.registry.validateToken(OUTSIDE_TOKEN)!,
        'worktree.list'
      )
    ).toMatch(/from outside/)
    expect(
      forkDeviceApprovalWait(
        downgraded.server,
        downgraded.registry.getDevice(laptop.deviceId)!,
        'worktree.list'
      )
    ).toMatch(/from outside/)
  })

  it('tells the paired phones and desktops of a held row on a host with no window or inbox webhook', () => {
    setIdleRecoveryDesktopNotifier(null)
    const notifications = new RuntimeMobileNotificationController()
    const told: { title?: string; body?: string }[] = []
    notifications.onDispatched((event) => {
      if (event.type === 'notification') {
        told.push({ title: event.title, body: event.body })
      }
    })
    const start = () => {
      resetForkRowsRecordKeysForTests()
      const registry = new DeviceRegistry(dir)
      attachForkDeviceApproval(
        {
          getDeviceRegistry: () => registry,
          revokeMobileDevice: async (id: string) => registry.removeDevice(id),
          revokeRuntimeAccess: (id: string) => registry.removeDevice(id)
        },
        {
          userDataPath: dir,
          runtime: {
            requireStore: () => ({ getSettings: () => ({ forkDeviceApproval: false }) }),
            dispatchOwnerNotice: notifications.dispatchOwnerNotice.bind(notifications)
          }
        }
      )
      return registry
    }
    start()
    writeFileSync(file(), JSON.stringify([outsideRow]))
    start()
    expect(told).toEqual([
      { title: 'A device waits for approval', body: expect.stringContaining('Stranger laptop') }
    ])
  })
})
