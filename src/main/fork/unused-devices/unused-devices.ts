// BAD-2374 (FORK.md "A device nobody uses loses its access"): the hourly look at every paired device, the
// owner's notices, and what device approval asks before it lets a request through.
// Keep electron out of this file: orcad loads it.
import type { MobileSocketWiring } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import {
  isSupersededMobileTokenRow,
  type DeviceEntry
} from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  UNUSED_DEVICE_DAYS,
  UNUSED_DEVICE_WARNING_DAYS,
  type ForkUnusedDeviceAccess
} from '#shared/fork/unused-device-access'
import { readIdleRecoverySettings } from '#shared/fork/idle-recovery-settings'
import { sendForkNotifyTargets } from '../idle-recovery/idle-recovery-notify'
import {
  forkOwnerNoticeToPairedDevices,
  type NoticeRuntime
} from '../pairing-person/pairing-person-gate'
import { UnusedDeviceRecord } from './unused-device-record'

const SWEEP_MS = 60 * 60_000
const FIRST_SWEEP_MS = 60_000

export type UnusedDevicesServer = {
  getDeviceRegistry(): DeviceRegistry | null
  getMobileSocketWiring?(): Pick<MobileSocketWiring, 'closeSockets'> | null
}

/** A link nobody used has its own end, and a browser on this computer is not a device elsewhere. */
function isTracked(row: DeviceEntry): boolean {
  return row.lastSeenAt > 0 && !row.ephemeral && row.pairingReach !== 'this-computer'
}

let timers: ReturnType<typeof setTimeout>[] = []

export class UnusedDevices {
  private readonly record: UnusedDeviceRecord

  constructor(
    private readonly server: UnusedDevicesServer,
    private readonly runtime: NoticeRuntime,
    userDataPath: string
  ) {
    this.record = new UnusedDeviceRecord(userDataPath)
  }

  /** One clock for the process, on the last server made. */
  start(): void {
    timers.forEach(clearInterval)
    const look = (): void => this.sweep()
    timers = [setTimeout(look, FIRST_SWEEP_MS), setInterval(look, SWEEP_MS)]
    timers.forEach((timer) => timer.unref?.())
  }

  /** The row that ended: this one, or the pairing its key came from. A phone's desktop is not asked. */
  endedRow(registry: DeviceRegistry, device: DeviceEntry): DeviceEntry | undefined {
    return keyLineage(registry, device).find((row) => this.record.hasEnded(row.deviceId))
  }

  /** A request let through counts for the device and everything it was paired through. */
  used(chain: readonly DeviceEntry[], now: number, server: boolean): void {
    chain.forEach((row, index) => {
      if (isTracked(row)) {
        const sameDevice = index === 0 || chain[index - 1].forkedFrom === row.deviceId
        this.record.used(row.deviceId, now, server && sameDevice && row.scope === 'runtime')
      }
    })
  }

  accessOf(registry: DeviceRegistry, device: DeviceEntry): ForkUnusedDeviceAccess | null {
    const row = this.endedRow(registry, device) ?? device
    return isTracked(row) ? this.record.accessOf(row.deviceId, Date.now()) : null
  }

  async keep(registry: DeviceRegistry, device: DeviceEntry, keep: boolean): Promise<boolean> {
    for (const row of keyLineage(registry, device)) {
      this.record.keep(row.deviceId, keep, Date.now())
    }
    return this.record.save()
  }

  async letBackIn(registry: DeviceRegistry, device: DeviceEntry): Promise<boolean> {
    for (const row of keyLineage(registry, device)) {
      this.record.letBackIn(row.deviceId, Date.now())
    }
    return this.record.save()
  }

  sweep(now = Date.now()): void {
    const registry = this.server.getDeviceRegistry()
    if (!registry?.isReadable()) {
      return
    }
    const rows = registry.listDevices()
    const connected = this.connectedIds(rows)
    const { warned, ended } = this.record.sweep(
      rows.filter(isTracked).map(({ deviceId, lastSeenAt }) => ({
        deviceId,
        lastSeenAt,
        connected: connected.has(deviceId)
      })),
      now
    )
    this.record.retain(new Set(rows.map((row) => row.deviceId)))
    void this.record.save()
    const names = (ids: readonly string[]): string[] => [
      ...new Set(
        rows
          .filter((row) => ids.includes(row.deviceId) && !isSupersededMobileTokenRow(row, rows))
          .map((row) => row.name)
      )
    ]
    this.tell('warned', names(warned))
    this.tell('ended', names(ended))
  }

  /** Every device with an open connection, and what it was paired through. */
  private connectedIds(rows: readonly DeviceEntry[]): Set<string> {
    const ids: (string | undefined)[] = []
    // The sockets' only public walk; nothing is closed.
    this.server.getMobileSocketWiring?.()?.closeSockets((socket) => {
      ids.push(socket.device.deviceId)
      return false
    })
    const connected = new Set<string>()
    for (let id = ids.pop(); id !== undefined || ids.length > 0; id = ids.pop()) {
      const row = rows.find((candidate) => candidate.deviceId === id)
      if (row && !connected.has(row.deviceId)) {
        connected.add(row.deviceId)
        ids.push(...[row.forkedFrom, row.parentDeviceId].filter((via) => via !== undefined))
      }
    }
    return connected
  }

  private tell(kind: 'warned' | 'ended', names: readonly string[]): void {
    if (names.length === 0) {
      return
    }
    const listed = names.join(', ').slice(0, 200)
    const where = 'Settings > Blackfish > Device approval'
    const { title, body } = {
      warned: {
        title: 'A paired device is about to lose its access',
        body: `Not used for a long time: ${listed}. Its access ends in ${UNUSED_DEVICE_WARNING_DAYS} days unless it connects, or you keep it in ${where}.`
      },
      ended: {
        title: 'A paired device lost its access',
        body: `Not used for ${UNUSED_DEVICE_DAYS} days: ${listed}. Let it back in, or remove it, in ${where}.`
      }
    }[kind]
    const targets = readIdleRecoverySettings(this.settings())
    void sendForkNotifyTargets({
      logTag: 'unused-devices',
      desktop: { title, body },
      webhookUrl: targets.notifyWebhookUrl,
      command: targets.notifyCommand,
      payload: () =>
        JSON.stringify({
          event: kind === 'warned' ? 'unused-device-warning' : 'unused-device-ended',
          devices: names,
          at: new Date().toISOString()
        })
    })
    forkOwnerNoticeToPairedDevices(
      this.runtime,
      { id: `fork-unused-device:${kind}:${names.join(',')}`.slice(0, 300), title, body },
      'an unused device'
    )
  }

  private settings(): Parameters<typeof readIdleRecoverySettings>[0] {
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the app's settings; the reader checks each field.
      return this.runtime.parts.host.requireStore().getSettings() as Parameters<
        typeof readIdleRecoverySettings
      >[0]
    } catch {
      // No settings store: the desktop notice still goes.
      return undefined
    }
  }
}

/** The device and the rows its key replaced: one device to its owner. */
function keyLineage(registry: DeviceRegistry, device: DeviceEntry): DeviceEntry[] {
  const chain = [device]
  for (let id = device.forkedFrom; id; id = chain.at(-1)?.forkedFrom) {
    const row = registry.getDevice(id)
    if (!row || chain.includes(row)) {
      break
    }
    chain.push(row)
  }
  return chain
}
