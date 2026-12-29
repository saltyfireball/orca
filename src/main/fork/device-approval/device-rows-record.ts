// BAD-1579 (FORK.md "The device file needs a person too"): upstream adopts an outside edit of
// orca-devices.json within a second, so the file was a door past the person on the pairing methods.
// The app records each row it writes (fork-device-rows.json: id, name and a fingerprint of what lets
// the row in); a row from disk that the record does not match is held as waiting for a person, and
// a recorded row gone from disk raises a notice naming it (the removal stands). The record is shared
// by every process of this app on the data folder, so it is re-read before it is trusted or written.
// BAD-1676: each entry is signed with a key the row's writer does not hold (rows-record-key.ts), a
// missing record or one that fails its key holds every row for a person, and the first start with
// the key adopts the rows the old unkeyed record vouched for, once, and tells the owner.
// Keep electron out of this file: orcad loads it.
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import type { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import type { DeviceRegistryStore } from '../../runtime/rpc/server/pairing/device-registry-store'
import { stripPlaintextTokensForDisk } from '../../runtime/rpc/server/pairing/device-token-hash'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'
import { DEVICE_ROWS_RECORD_FILE } from '../../../shared/fork/pairing-files'
import {
  checkRowsWithKeyedCopy,
  forkTraceRolledForward,
  keepKeyedCopy,
  keyedCopyPath
} from './rows-record-keyed-copy'
import {
  forkRowsRecordKey,
  keyedFingerprint,
  RECORD_VERSION,
  vouchedRows,
  type RecordedRow,
  type Rows,
  type RowsRead,
  type RowsRecordKey
} from './rows-record-key'
import { logRowsHeldWithoutKey } from './rows-record-key-shared-folder'

/** `appeared`: rows the record does not vouch for, held; `unvouched`: every row held, as the record
 *  was missing, unkeyed or failed its key. */
export type DeviceFileNoticeKind = 'appeared' | 'unvouched' | 'removed'
export type DeviceFileNotice = (
  kind: DeviceFileNoticeKind,
  names: readonly string[],
  file?: 'devices' | 'bot-share'
) => void
// Set by attachForkDeviceApproval: the CLI also loads the registry, and must not load the notifier.
let notifyForkDeviceFileEdit: DeviceFileNotice = () => {}

export function setForkDeviceFileNotice(notice: DeviceFileNotice): void {
  notifyForkDeviceFileEdit = notice
}

export type { RecordedRow }
type Recorded = RecordedRow

/** What lets a row in, as it is on disk: a swapped token hash or key is not the row the app wrote. */
function fieldsOf(device: DeviceEntry): unknown[] {
  const row = stripPlaintextTokensForDisk(device)
  return [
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
}

/** The record as it is on disk; null when there is none, version 0 when it is unreadable. */
export function readRowsRecord(path: string): RowsRead | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    return unreadRows(error)
  }
  return parseRows(raw)
}

/** readRowsRecord off the main thread (BAD-1652), for a store whose own writes are async. */
export async function readRowsRecordAsync(path: string): Promise<RowsRead | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    return unreadRows(error)
  }
  return parseRows(raw)
}

function unreadRows(error: unknown): RowsRead | null {
  return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : { version: 0, rows: new Map() }
}

function parseRows(raw: string): RowsRead {
  const rows: Rows = new Map()
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown
      rows?: Record<string, Partial<Recorded>>
    }
    for (const [id, entry] of Object.entries(parsed.rows ?? {})) {
      if (typeof entry?.fingerprint === 'string') {
        rows.set(id, { name: String(entry.name ?? ''), fingerprint: entry.fingerprint })
      }
    }
    return { version: typeof parsed.version === 'number' ? parsed.version : 1, rows }
  } catch {
    // Why: an unreadable record vouches for nobody; every row from disk then waits for a person.
    return { version: 0, rows: new Map() }
  }
}

class DeviceRowsRecord {
  private readonly path: string
  private readonly key: RowsRecordKey
  private readonly held = new Set<string>()

  constructor(registryPath: string) {
    this.path = join(dirname(registryPath), DEVICE_ROWS_RECORD_FILE)
    this.key = forkRowsRecordKey(dirname(registryPath))
  }

  isHeld(deviceId: string): boolean {
    return this.held.has(deviceId)
  }

  /** BAD-1752: why every row is held when this run could not read the key, else null. */
  keyProblem(): string | null {
    return this.key.key ? null : (this.key.problem ?? 'unknown')
  }

  /** At start: rows the keyed record does not vouch for wait; with no record, every row waits. */
  loaded(devices: readonly DeviceEntry[]): void {
    const read = readRowsRecord(this.path)
    const copy = readRowsRecord(keyedCopyPath(this.path))
    const check = checkRowsWithKeyedCopy(read, devices, this.key, fieldsOf, (row) => row.name, copy)
    this.hold(check.held, check.unvouched ? 'unvouched' : 'appeared')
    logRowsHeldWithoutKey(
      this.key,
      'the device file',
      check.held.map((row) => row.name)
    )
    if (check.rolledForward !== undefined) {
      forkTraceRolledForward('devices', check.rolledForward, check.held.length)
    }
    keepKeyedCopy(this.path, read, copy)
    if (check.write) {
      const write = check.write
      this.update(() => write)
    }
    const rows = vouchedRows(read)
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
        current.set(row.deviceId, this.recorded(row))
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
      const rows = vouchedRows(readRowsRecord(this.path))
      const key = this.key.key
      this.hold(
        added.filter(
          (row) =>
            !key || rows.get(row.deviceId)?.fingerprint !== keyedFingerprint(key, fieldsOf(row))
        ),
        'appeared'
      )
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

  private hold(devices: readonly DeviceEntry[], kind: 'appeared' | 'unvouched'): void {
    const strangers = devices.filter((row) => !this.held.has(row.deviceId))
    for (const row of strangers) {
      this.held.add(row.deviceId)
    }
    if (strangers.length > 0) {
      notifyForkDeviceFileEdit(
        kind,
        strangers.map((row) => row.name)
      )
    }
  }

  private recorded(row: DeviceEntry): Recorded {
    return { name: row.name, fingerprint: keyedFingerprint(this.key.key!, fieldsOf(row)) }
  }

  private update(change: (current: Rows) => Rows | null): void {
    updateRowsRecord(this.path, this.key, change)
  }
}

/** Re-reads a record, applies `change`, and writes it keyed when it changed, is not there yet or is
 *  not keyed. With no key nothing is written: the record keeps what it vouched for. */
export function updateRowsRecord(
  path: string,
  { key }: RowsRecordKey,
  change: (current: Rows) => Rows | null
): void {
  const next = key ? changedRows(readRowsRecord(path), change) : null
  if (!next) {
    return
  }
  try {
    writeDurableSecureJsonFile(path, recordFile(next))
    writeDurableSecureJsonFile(keyedCopyPath(path), recordFile(next))
  } catch (error) {
    console.error('[device-rows] Could not save the record of paired device rows:', error)
  }
}

/** updateRowsRecord off the main thread (BAD-1652); resolves whether the record is on disk. */
export async function updateRowsRecordAsync(
  path: string,
  { key }: RowsRecordKey,
  change: (current: Rows) => Rows | null
): Promise<boolean> {
  if (!key) {
    return false
  }
  const next = changedRows(await readRowsRecordAsync(path), change)
  if (!next) {
    return true
  }
  try {
    await writeForkSecureJson(path, recordFile(next))
    await writeForkSecureJson(keyedCopyPath(path), recordFile(next))
    return true
  } catch (error) {
    console.error('[device-rows] Could not save the record of paired device rows:', error)
    return false
  }
}

function recordFile(rows: Rows): { version: number; rows: Record<string, Recorded> } {
  return { version: RECORD_VERSION, rows: Object.fromEntries(rows) }
}

/** The rows to write, or null when the record stays as it is. */
function changedRows(onDisk: RowsRead | null, change: (current: Rows) => Rows | null): Rows | null {
  const current = new Map(vouchedRows(onDisk))
  const before = JSON.stringify([...current])
  const next = change(current)
  if (!next) {
    return null
  }
  // Why: an empty first record is written too, or the next start would hold every row.
  const keyed = onDisk?.version === RECORD_VERSION
  return keyed && JSON.stringify([...next]) === before ? null : next
}

const records = new WeakMap<DeviceRegistryStore, DeviceRowsRecord>()
/** Approval asks with the registry; the store loads and saves the rows. */
const stores = new WeakMap<DeviceRegistry, DeviceRegistryStore>()

/** Hook in DeviceRegistry's constructor: whose rows its approval checks read. */
export function forkDeviceRowsOwner(registry: DeviceRegistry, store: DeviceRegistryStore): void {
  stores.set(registry, store)
}

function recordOf(registry: DeviceRegistry): DeviceRowsRecord | undefined {
  const store = stores.get(registry)
  return store && records.get(store)
}

/** BAD-2160: whether this registry's rows are recorded; without it no row from outside is held. */
export function forkDeviceRowsRecorded(registry: DeviceRegistry): boolean {
  return recordOf(registry) !== undefined
}

/** Hook in DeviceRegistryStore.load, once the file's rows are in memory. */
export function forkDeviceRowsLoaded(
  store: DeviceRegistryStore,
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
export function forkDeviceRowsSaving(
  store: DeviceRegistryStore,
  next: readonly DeviceEntry[]
): void {
  records.get(store)?.saving(next)
}

/** Hook after a save (`next` is what the app wrote) or an adopted edit (`next` is memory). */
export function forkDeviceRowsMerged(
  store: DeviceRegistryStore,
  before: readonly DeviceEntry[],
  next: readonly DeviceEntry[],
  result: readonly DeviceEntry[]
): void {
  records.get(store)?.merged(before, next, result)
}

/** True while the row came from outside the app and no person has approved it. */
export function forkDeviceRowHeld(registry: DeviceRegistry, deviceId: string): boolean {
  return recordOf(registry)?.isHeld(deviceId) ?? false
}

/** BAD-1752: why every row of the store is held when its key could not be read, else null. */
export function forkDeviceRowsKeyProblem(registry: DeviceRegistry): string | null {
  return recordOf(registry)?.keyProblem() ?? null
}

export function forkApproveDeviceRows(
  registry: DeviceRegistry,
  rows: readonly DeviceEntry[]
): void {
  recordOf(registry)?.approve(rows)
}
