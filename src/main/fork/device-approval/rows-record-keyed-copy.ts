// BAD-1728 (FORK.md "The device file needs a person too"): each keyed rows record keeps a copy
// (`*.keyed.json`) that no build before it reads or writes, so after a rollback to a build before
// BAD-1676 rewrote the record unkeyed, the next start adopts what the copy vouches for, once.
// Keep electron out of this file: orcad loads it.
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import { recordDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'
import {
  checkRowsAtStart,
  keyedFingerprint,
  RECORD_VERSION,
  type Rows,
  type RowsRead,
  type RowsRecordKey,
  type StartCheck
} from './rows-record-key'

/** The keyed copy beside a record, which no build before BAD-1728 reads or writes. */
export function keyedCopyPath(recordPath: string): string {
  return `${recordPath.replace(/\.json$/, '')}.keyed.json`
}

/** checkRowsAtStart, and after a build before BAD-1676 rewrote the record unkeyed (a rollback, then
 *  this roll-forward) the rows the keyed copy vouches for under this start's key, kept once
 *  (`rolledForward`, how many). The unkeyed record vouches for none, and a key a script replaced
 *  opens no entry of the copy, so then every row is held as checkRowsAtStart holds them. */
export function checkRowsWithKeyedCopy<T extends { deviceId: string }>(
  read: RowsRead | null,
  devices: readonly T[],
  rowsKey: RowsRecordKey,
  fields: (row: T) => unknown[],
  name: (row: T) => string,
  copy: RowsRead | null
): StartCheck<T> & { rolledForward?: number } {
  const { key } = rowsKey
  if (key && read?.version === 1 && copy?.version === RECORD_VERSION) {
    const write: Rows = new Map()
    for (const row of devices) {
      const fingerprint = keyedFingerprint(key, fields(row))
      if (copy.rows.get(row.deviceId)?.fingerprint === fingerprint) {
        write.set(row.deviceId, { name: name(row), fingerprint })
      }
    }
    if (write.size > 0) {
      const held = devices.filter((row) => !write.has(row.deviceId))
      return { held, unvouched: false, write, rolledForward: write.size }
    }
  }
  return checkRowsAtStart(read, devices, rowsKey, fields, name)
}

function keyedRecordFile(rows: Rows): { version: number; rows: Record<string, unknown> } {
  return { version: RECORD_VERSION, rows: Object.fromEntries(rows) }
}

/** BAD-1728: a keyed record's copy, made where a build before it left none (or another). */
export function keepKeyedCopy(path: string, read: RowsRead | null, copy: RowsRead | null): void {
  if (read?.version !== RECORD_VERSION || sameRows(read, copy)) {
    return
  }
  try {
    writeDurableSecureJsonFile(keyedCopyPath(path), keyedRecordFile(read.rows))
  } catch (error) {
    console.error('[device-rows] Could not save the keyed copy of the record:', error)
  }
}

/** keepKeyedCopy off the main thread, for the async stores. */
export async function keepKeyedCopyAsync(
  path: string,
  read: RowsRead | null,
  copy: RowsRead | null
): Promise<void> {
  if (read?.version !== RECORD_VERSION || sameRows(read, copy)) {
    return
  }
  await writeForkSecureJson(keyedCopyPath(path), keyedRecordFile(read.rows)).catch(
    (error: unknown) =>
      console.error('[device-rows] Could not save the keyed copy of the record:', error)
  )
}

const sameRows = (read: RowsRead, copy: RowsRead | null): boolean =>
  copy?.version === RECORD_VERSION &&
  JSON.stringify([...read.rows]) === JSON.stringify([...copy.rows])

/** BAD-1728: one trace row for a roll-forward that adopted rows from the keyed copy. */
export function forkTraceRolledForward(
  file: 'devices' | 'bot-share',
  adopted: number,
  held: number
): void {
  console.warn(
    `[device-rows] The ${file} record was rewritten by an older build: adopted ${adopted} rows from its keyed copy, ${held} wait for a person.`
  )
  recordDurableCrashBreadcrumb('fork_device_rows_roll_forward', { file, adopted, held })
}
