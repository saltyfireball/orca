// BAD-1676 (FORK.md "The device file needs a person too"): the key the records of device and share
// rows sign their entries with (HMAC-SHA256), so a script that writes a row and its record entry
// cannot vouch for it without the key. 32 random bytes, sealed by the OS keychain (or orcad's host
// key) through the app's secret store where one seals; where nothing seals, a plain owner-only file,
// which a script that reads it can still use (said in FORK.md). A key file that cannot be read or
// unsealed this run gives no key: every row is held and no record is written. Read once per start
// for each data folder. Keep electron out of this file: orcad loads it.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  ROWS_RECORD_PLAIN_KEY_FILE,
  ROWS_RECORD_SEALED_KEY_FILE
} from '../../../shared/fork/pairing-files'

const KEY_HEX = /^[0-9a-f]{64}$/

/** This start's key, or null when it could not be read; `created` when this start made it. */
export type RowsRecordKey = { key: Buffer | null; created: boolean }

const keys = new Map<string, RowsRecordKey>()

function sealingStore(): SecretStore | null {
  try {
    if (!hasSecretStore()) {
      return null
    }
    const store = getSecretStore()
    const kind = store.describeSealing?.().kind
    // Why: a mock keychain (a test switch) seals with a fixed password, so it seals nothing.
    const real = (kind === 'os-keychain' || kind === 'host-key') && store.mockKeychain?.() !== true
    return real && store.isEncryptionAvailable() ? store : null
  } catch {
    return null
  }
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** The key in `path`, null when the file is not there; throws when it is there but unusable. */
function readKeyFile(path: string, unseal: ((sealed: Buffer) => string) | null): Buffer | null {
  let raw: Buffer
  try {
    raw = readFileSync(path)
  } catch (error) {
    if (missing(error)) {
      return null
    }
    throw error
  }
  if (!unseal) {
    throw new Error('the key is sealed and nothing can unseal it in this run')
  }
  const hex = unseal(raw).trim()
  if (!KEY_HEX.test(hex)) {
    throw new Error('the key file is malformed')
  }
  return Buffer.from(hex, 'hex')
}

function readKey(dir: string): Buffer | null {
  const store = sealingStore()
  return (
    readKeyFile(
      join(dir, ROWS_RECORD_SEALED_KEY_FILE),
      store ? (sealed) => store.decryptString(sealed) : null
    ) ?? readKeyFile(join(dir, ROWS_RECORD_PLAIN_KEY_FILE), (plain) => plain.toString('utf8'))
  )
}

/** Writes a new key whole, then links it in, so no reader sees half of it and the first wins. */
function createKey(dir: string): boolean {
  const store = sealingStore()
  const fresh = randomBytes(32).toString('hex')
  const path = join(dir, store ? ROWS_RECORD_SEALED_KEY_FILE : ROWS_RECORD_PLAIN_KEY_FILE)
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    writeFileSync(staging, store ? store.encryptString(fresh) : fresh, { mode: 0o600 })
    linkSync(staging, path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
      throw error
    }
    return false
  } finally {
    rmSync(staging, { force: true })
  }
}

function loadKey(dir: string): RowsRecordKey {
  try {
    const kept = readKey(dir)
    if (kept) {
      return { key: kept, created: false }
    }
    const created = createKey(dir)
    return { key: readKey(dir), created }
  } catch (error) {
    console.error('[device-rows] Could not read the key of the device rows records:', error)
    return { key: null, created: false }
  }
}

/** The records' key for the data folder `dir`, read (or made) once per start. */
export function forkRowsRecordKey(dir: string): RowsRecordKey {
  let key = keys.get(dir)
  if (!key) {
    key = loadKey(dir)
    keys.set(dir, key)
  }
  return key
}

/** A record entry: the row's fields signed with the key. */
export function keyedFingerprint(key: Buffer, fields: readonly unknown[]): string {
  return createHmac('sha256', key).update(JSON.stringify(fields)).digest('hex')
}

/** The unkeyed entry of the records before BAD-1676, read once to adopt the rows they held. */
export function legacyFingerprint(fields: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

/** A record entry: the row's name and its signed fingerprint. */
export type RecordedRow = { name: string; fingerprint: string }
export type Rows = Map<string, RecordedRow>

/** BAD-1676: the record's format; 1 was the unkeyed sha256 of each row. */
export const RECORD_VERSION = 2

/** A record as read: its version (0 when unreadable) and its entries. */
export type RowsRead = { version: number; rows: Rows }

/** The entries a record vouches for: none unless it is keyed. */
export function vouchedRows(read: RowsRead | null): Rows {
  return read?.version === RECORD_VERSION ? read.rows : new Map()
}

/** What a start makes of a record and the rows on disk (BAD-1676). */
export type StartCheck<T> = {
  /** Rows no person approved: `unvouched` when the record vouched for none of them. */
  held: T[]
  unvouched: boolean
  /** Rows the old unkeyed record vouched for, kept once as the key is made. */
  adopted: T[]
  /** The record to write now, or null to leave it. */
  write: Rows | null
}

export function checkRowsAtStart<T extends { deviceId: string }>(
  read: RowsRead | null,
  devices: readonly T[],
  { key, created }: RowsRecordKey,
  fields: (row: T) => unknown[],
  name: (row: T) => string
): StartCheck<T> {
  if (!key) {
    return { held: [...devices], unvouched: true, adopted: [], write: null }
  }
  if (read?.version === RECORD_VERSION) {
    const held = devices.filter(
      (row) => read.rows.get(row.deviceId)?.fingerprint !== keyedFingerprint(key, fields(row))
    )
    return { held, unvouched: false, adopted: [], write: null }
  }
  // Why only with a key made this start: an old record beside a key is one rewritten from outside.
  if (read?.version === 1 && created) {
    const adopted = devices.filter(
      (row) => read.rows.get(row.deviceId)?.fingerprint === legacyFingerprint(fields(row))
    )
    const write: Rows = new Map(
      adopted.map((row) => [
        row.deviceId,
        { name: name(row), fingerprint: keyedFingerprint(key, fields(row)) }
      ])
    )
    const held = devices.filter((row) => !write.has(row.deviceId))
    return { held, unvouched: false, adopted, write }
  }
  return { held: [...devices], unvouched: devices.length > 0, adopted: [], write: new Map() }
}

/** Tests: forget every key read, as a restart does. */
export function resetForkRowsRecordKeysForTests(): void {
  keys.clear()
}
