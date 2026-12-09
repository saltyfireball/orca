// BAD-1579 (FORK.md "The device file needs a person too"): upstream adopts an outside edit of
// orca-devices.json within a second, so the file was a door past the person on the pairing methods.
// The app records each row it writes (fork-device-rows.json: id, name and a fingerprint of what lets
// the row in); a row from disk that the record does not match is held as waiting for a person, and
// a recorded row gone from disk raises a notice naming it (the removal stands). The record is shared
// by every process of this app on the data folder, so it is re-read before it is trusted or written.
// Keep electron out of this file: orcad loads it.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import { stripPlaintextTokensForDisk } from '../../runtime/rpc/server/pairing/device-token-hash'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'
import { DEVICE_ROWS_RECORD_FILE } from '../../../shared/fork/pairing-files'

type DeviceFileNotice = (kind: 'appeared' | 'removed', names: readonly string[]) => void
// Set by attachForkDeviceApproval: the CLI also loads the registry, and must not load the notifier.
let notifyForkDeviceFileEdit: DeviceFileNotice = () => {}

export function setForkDeviceFileNotice(notice: DeviceFileNotice): void {
  notifyForkDeviceFileEdit = notice
}

export type RecordedRow = { name: string; fingerprint: string }
type Recorded = RecordedRow
type Rows = Map<string, Recorded>

/** What lets a row in, as it is on disk: a swapped token hash or key is not the row the app wrote. */
function fingerprint(device: DeviceEntry): string {
  const row = stripPlaintextTokensForDisk(device)
  return createHash('sha256')
    .update(
      JSON.stringify([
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
      ])
    )
    .digest('hex')
}

/** The record as it is on disk; null when there is none, empty when it is unreadable. */
export function readRowsRecord(path: string): Rows | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    return unreadRows(error)
  }
  return parseRows(raw)
}

/** readRowsRecord off the main thread (BAD-1652), for a store whose own writes are async. */
export async function readRowsRecordAsync(path: string): Promise<Rows | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    return unreadRows(error)
  }
  return parseRows(raw)
}

function unreadRows(error: unknown): Rows | null {
  return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : new Map()
}

function parseRows(raw: string): Rows {
  const rows: Rows = new Map()
  try {
    const parsed = JSON.parse(raw) as { rows?: Record<string, Partial<Recorded>> }
    for (const [id, entry] of Object.entries(parsed.rows ?? {})) {
      if (typeof entry?.fingerprint === 'string') {
        rows.set(id, { name: String(entry.name ?? ''), fingerprint: entry.fingerprint })
      }
    }
  } catch {
    // Why: an unreadable record vouches for nobody; every row from disk then waits for a person.
  }
  return rows
}

class DeviceRowsRecord {
  private readonly path: string
  private readonly held = new Set<string>()

  constructor(registryPath: string) {
    this.path = join(dirname(registryPath), DEVICE_ROWS_RECORD_FILE)
  }

  isHeld(deviceId: string): boolean {
    return this.held.has(deviceId)
  }

  /** At start: no record yet records every row (the upgrade); otherwise unmatched rows wait. */
  loaded(devices: readonly DeviceEntry[]): void {
    const rows = readRowsRecord(this.path)
    if (rows === null) {
      this.update(() => new Map(devices.map((row) => [row.deviceId, recorded(row)])))
      return
    }
    this.holdUnmatched(devices, rows)
    const present = new Set(devices.map((row) => row.deviceId))
    const gone = [...rows].filter(([id]) => !present.has(id))
    if (gone.length > 0) {
      notifyForkDeviceFileEdit(
        'removed',
        gone.map(([, entry]) => entry.name || 'unnamed device')
      )
      this.update((current) => {
        for (const [id] of gone) {
          current.delete(id)
        }
        return current
      })
    }
  }

  /** Before a save is published: the app's own rows (never a held one) go in the record. */
  saving(next: readonly DeviceEntry[]): void {
    const own = next.filter((row) => !this.held.has(row.deviceId))
    this.update((current) => {
      for (const row of own) {
        current.set(row.deviceId, recorded(row))
      }
      return current
    })
  }

  /** After a save or an adopted edit: rows disk added are held, rows disk removed are told. */
  merged(
    before: readonly DeviceEntry[],
    next: readonly DeviceEntry[],
    result: readonly DeviceEntry[]
  ): void {
    const nextIds = new Set(next.map((row) => row.deviceId))
    const resultIds = new Set(result.map((row) => row.deviceId))
    const added = result.filter((row) => !nextIds.has(row.deviceId))
    if (added.length > 0) {
      this.holdUnmatched(added, readRowsRecord(this.path) ?? new Map())
    }
    const removedOutside = next.filter((row) => !resultIds.has(row.deviceId))
    if (removedOutside.length > 0) {
      notifyForkDeviceFileEdit(
        'removed',
        removedOutside.map((row) => row.name)
      )
    }
    const dropped = [...before, ...removedOutside]
      .map((row) => row.deviceId)
      .filter((id) => !resultIds.has(id))
    if (dropped.length > 0) {
      for (const id of dropped) {
        this.held.delete(id)
      }
      this.update((current) => {
        const changed = dropped.some((id) => current.delete(id))
        return changed ? current : null
      })
    }
  }

  /** A person approved these rows (fork.devices.approve): they are the app's from now on. */
  approve(rows: readonly DeviceEntry[]): void {
    for (const row of rows) {
      this.held.delete(row.deviceId)
    }
    this.saving(rows)
  }

  private holdUnmatched(devices: readonly DeviceEntry[], rows: Rows): void {
    const strangers = devices.filter(
      (row) =>
        rows.get(row.deviceId)?.fingerprint !== fingerprint(row) && !this.held.has(row.deviceId)
    )
    for (const row of strangers) {
      this.held.add(row.deviceId)
    }
    if (strangers.length > 0) {
      notifyForkDeviceFileEdit(
        'appeared',
        strangers.map((row) => row.name)
      )
    }
  }

  private update(change: (current: Rows) => Rows | null): void {
    updateRowsRecord(this.path, change)
  }
}

/** Re-reads a record, applies `change`, and writes it when it changed or is not there yet. */
export function updateRowsRecord(path: string, change: (current: Rows) => Rows | null): void {
  const next = changedRows(readRowsRecord(path), change)
  if (!next) {
    return
  }
  try {
    writeDurableSecureJsonFile(path, { version: 1, rows: Object.fromEntries(next) })
  } catch (error) {
    console.error('[device-rows] Could not save the record of paired device rows:', error)
  }
}

/** updateRowsRecord off the main thread (BAD-1652); resolves whether the record is on disk. */
export async function updateRowsRecordAsync(
  path: string,
  change: (current: Rows) => Rows | null
): Promise<boolean> {
  const next = changedRows(await readRowsRecordAsync(path), change)
  if (!next) {
    return true
  }
  try {
    await writeForkSecureJson(path, { version: 1, rows: Object.fromEntries(next) })
    return true
  } catch (error) {
    console.error('[device-rows] Could not save the record of paired device rows:', error)
    return false
  }
}

/** The rows to write, or null when the record stays as it is. */
function changedRows(onDisk: Rows | null, change: (current: Rows) => Rows | null): Rows | null {
  const current = onDisk ?? new Map()
  const before = JSON.stringify([...current])
  const next = change(current)
  // Why: an empty first record is written too, or the next start would take every row as ours.
  if (!next || (onDisk !== null && JSON.stringify([...next]) === before)) {
    return null
  }
  return next
}

function recorded(row: DeviceEntry): Recorded {
  return { name: row.name, fingerprint: fingerprint(row) }
}

/** The device registry store, held only as an identity key. */
type DeviceStoreKey = WeakKey
const records = new WeakMap<DeviceStoreKey, DeviceRowsRecord>()

/** Hook in DeviceRegistryStore.load, once the file's rows are in memory. */
export function forkDeviceRowsLoaded(
  store: DeviceStoreKey,
  registryPath: string,
  devices: readonly DeviceEntry[],
  readable: boolean
): void {
  const record = new DeviceRowsRecord(registryPath)
  records.set(store, record)
  if (readable) {
    record.loaded(devices)
  }
}

/** Hook in DeviceRegistryStore.save, before the write. */
export function forkDeviceRowsSaving(store: DeviceStoreKey, next: readonly DeviceEntry[]): void {
  records.get(store)?.saving(next)
}

/** Hook after a save (`next` is what the app wrote) or an adopted edit (`next` is memory). */
export function forkDeviceRowsMerged(
  store: DeviceStoreKey,
  before: readonly DeviceEntry[],
  next: readonly DeviceEntry[],
  result: readonly DeviceEntry[]
): void {
  records.get(store)?.merged(before, next, result)
}

/** True while the row came from outside the app and no person has approved it. */
export function forkDeviceRowHeld(store: DeviceStoreKey, deviceId: string): boolean {
  return records.get(store)?.isHeld(deviceId) ?? false
}

export function forkApproveDeviceRows(store: DeviceStoreKey, rows: readonly DeviceEntry[]): void {
  records.get(store)?.approve(rows)
}
