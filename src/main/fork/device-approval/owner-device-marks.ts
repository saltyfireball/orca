// Fork (BAD-1150, FORK.md "Owner's own devices"): the paired devices the owner marked as theirs,
// by the host's device id, kept in fork-owner-devices.json (owner-only file mode). Read only by a
// custom ACP agent's `_meta.orca.author`. A mark lives as long as its pairing row: a removed row's
// mark reads unmarked and is dropped. Set only from this computer's own window. (BAD-1502) The
// device key a marked phone moves to (`forkedFrom`) reads marked while its source row is.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeForkSecureFile } from '../secure-write/fork-secure-write'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { ForkDeviceActionResult } from '../../../shared/fork/device-approval'

export const OWNER_DEVICES_FILE = 'fork-owner-devices.json'

const MarksFileSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), devices: z.array(z.string().min(1)) })
)

type MarksHost = {
  registry: () => DeviceRegistry | null
  path: string
  marked: Set<string>
  /** Until the file is read nothing is marked, so no turn reads as the owner's by accident. */
  loaded: Promise<void>
  /** Writes in order, each the whole list. */
  writes: Promise<unknown>
  /** A read dropped a removed pairing's mark that the file still holds. */
  pruned: boolean
}

let activeHost: MarksHost | null = null

async function readMarks(path: string): Promise<Set<string>> {
  try {
    const parsed = MarksFileSchema.safeParse(JSON.parse(await readFile(path, 'utf8')))
    if (parsed.success) {
      return new Set(parsed.data.devices)
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.error('[owner-devices] Could not read the owner devices file:', error)
    }
  }
  // Why: a missing or unreadable file marks nobody.
  return new Set()
}

function persist(host: MarksHost, marked: ReadonlySet<string>): Promise<unknown> {
  const contents = JSON.stringify({ version: 1, devices: [...marked] }, null, 2)
  const write = host.writes.then(() => writeForkSecureFile(host.path, contents, { durable: true }))
  // A failed write fails its own caller; the next write still runs.
  host.writes = write.catch(() => undefined)
  return write
}

const logSaveError = (error: unknown): void => {
  console.error('[owner-devices] Could not save the owner devices file:', error)
}

/** Beside device approval in the RPC server's constructor; the last server made answers. */
export function attachForkOwnerDeviceMarks(
  server: { getDeviceRegistry(): DeviceRegistry | null },
  userDataPath: string
): void {
  const path = join(userDataPath, OWNER_DEVICES_FILE)
  const host: MarksHost = {
    registry: () => server.getDeviceRegistry(),
    path,
    marked: new Set(),
    loaded: Promise.resolve(),
    writes: Promise.resolve(),
    pruned: false
  }
  host.loaded = readMarks(path).then((marked) => {
    host.marked = marked
  })
  activeHost = host
}

// Only a phone paired straight to this computer: a paired computer's person/agent split is a
// capability its own client declares, so an agent there could leave it out and read as the owner,
// and a relayed phone's traffic passes through such a computer.
export const forkOwnerMarkable = (row: DeviceEntry | null): row is DeviceEntry =>
  row !== null && !row.ephemeral && row.scope === 'mobile' && row.parentDeviceId === undefined

/** A mark on a device: its own, or (BAD-1502) its source's, when it is the device key the owner's
 *  marked phone moved to (`forkedFrom`, the upstream device-key migration). */
export type ForkOwnerDeviceMark = { row: DeviceEntry; inheritedFrom?: string }

/** The live row of a marked device. A mark whose pairing is gone reads unmarked and is dropped
 *  in memory; the window's list or a mark saves the file without it. */
function markedRow(host: MarksHost, deviceId: string): ForkOwnerDeviceMark | null {
  const row = host.registry()?.getDevice(deviceId) ?? null
  if (host.marked.has(deviceId)) {
    if (forkOwnerMarkable(row)) {
      return { row }
    }
    host.marked.delete(deviceId)
    host.pruned = true
    return null
  }
  // Only a kept device-key fork of a source still paired and marked in its own right: a removed,
  // revoked or unmarked source passes nothing on. The source's token holder had the mark already.
  const sourceId = row?.forkedFrom
  if (
    !forkOwnerMarkable(row) ||
    row.credentialKind !== 'device-key' ||
    sourceId === undefined ||
    !host.marked.has(sourceId)
  ) {
    return null
  }
  const source = markedRow(host, sourceId)
  return source && source.inheritedFrom === undefined ? { row, inheritedFrom: sourceId } : null
}

/** The owner's mark on a paired device, read now; null for any other device. */
export function forkOwnerDeviceMark(deviceId: string): ForkOwnerDeviceMark | null {
  const host = activeHost
  return host ? markedRow(host, deviceId) : null
}

/** The devices marked as the owner's, read now (BAD-1730); a removed pairing's mark is left out. */
export function forkOwnerMarkedDeviceIdsNow(): string[] {
  const host = activeHost
  return host ? [...host.marked].filter((id) => markedRow(host, id) !== null) : []
}

/** The host's name for a paired device the owner marked as theirs; null for any other. */
export function forkOwnerMarkedDeviceName(deviceId: string): string | null {
  return forkOwnerDeviceMark(deviceId)?.row.name ?? null
}

/** The marked devices, for the desktop window's list; saves out removed pairings. */
export async function forkOwnerMarkedDevices(): Promise<ReadonlySet<string>> {
  const host = activeHost
  if (!host) {
    return new Set()
  }
  await host.loaded
  // Deleting the entry being visited is safe in a Set loop.
  for (const id of host.marked) {
    markedRow(host, id)
  }
  if (host.pruned) {
    host.pruned = false
    await persist(host, host.marked).catch(logSaveError)
  }
  // BAD-1502: a phone's device key shows its source's mark.
  const inherited = (host.registry()?.listDevices() ?? []).filter(
    (row) => !host.marked.has(row.deviceId) && markedRow(host, row.deviceId) !== null
  )
  return new Set([...host.marked, ...inherited.map((row) => row.deviceId)])
}

/** A removed pairing's mark, dropped with it (`orca devices revoke`, the Settings card), and
 *  (BAD-1502) the mark of the row it moved from, so no other key of it inherits one. */
export async function forgetForkOwnerDevice(
  row: Pick<DeviceEntry, 'deviceId' | 'forkedFrom'>
): Promise<void> {
  const host = activeHost
  if (!host) {
    return
  }
  await host.loaded
  const dropped = [row.deviceId, row.forkedFrom].filter(
    (id) => id !== undefined && host.marked.delete(id)
  )
  if (dropped.length > 0) {
    await persist(host, host.marked).catch(logSaveError)
  }
}

/** Marks or unmarks one paired device; only this computer's own window may. */
export async function markForkOwnerDevice(
  caller: RpcCallerIdentity | undefined,
  deviceId: string,
  own: boolean
): Promise<ForkDeviceActionResult> {
  if (caller?.kind !== 'desktop') {
    throw new Error("Mark a device as the owner's own only in this computer's own window.")
  }
  const host = activeHost
  const row = host?.registry()?.getDevice(deviceId) ?? null
  if (!host || !forkOwnerMarkable(row)) {
    throw new Error(
      'Only a phone paired straight to this computer can be marked as yours (not a paired computer or a relayed phone).'
    )
  }
  await host.loaded
  // BAD-1502: Not mine on a device key also unmarks the row it moved from, which it inherits.
  const unmark = [deviceId, row.forkedFrom].filter(
    (id): id is string => id !== undefined && host.marked.has(id)
  )
  if (own ? !host.marked.has(deviceId) : unmark.length > 0) {
    const next = new Set(host.marked)
    if (own) {
      next.add(deviceId)
    } else {
      unmark.forEach((id) => next.delete(id))
    }
    // Saved first, so a failed write changes nothing.
    await persist(host, next)
    host.marked = next
    host.pruned = false
  }
  return { deviceId: row.deviceId, name: row.name }
}

export function resetForkOwnerDeviceMarksForTests(): void {
  activeHost = null
}
