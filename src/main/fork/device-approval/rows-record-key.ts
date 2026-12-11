// BAD-1676 (FORK.md "The device file needs a person too"): the key the records of device and share
// rows sign their entries with (HMAC-SHA256), so a script that writes a row and its record entry
// cannot vouch for it without the key. 32 random bytes, sealed by the OS keychain (or orcad's host
// key) through the app's secret store where one seals; where nothing seals, a plain owner-only file,
// which a script that reads it can still use (said in FORK.md). BAD-1713: where orcad's host key is
// on the host, a keychain-sealed key also gets a copy under it, so Electron and orcad serving the
// same data folder read one key. A key that cannot be read or unsealed this run gives no key: every
// row is held and no record is written. Read once per start for each data folder. Keep electron out of this file: orcad loads it.
// BAD-1724: orcad's host key is a file any script of the user reads, so the copy is made only where
// orcad serves the data folder (its marker or its instance lock there); elsewhere a copy is removed
// and the key replaced, the rows the old key vouched for signed again. An unkeyed (v1) record is
// never adopted: a script that deletes the key and writes one gets every row held.
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  ROWS_RECORD_HOST_SEALED_KEY_FILE,
  ROWS_RECORD_ORCAD_SERVES_FILE,
  ROWS_RECORD_PLAIN_KEY_FILE,
  ROWS_RECORD_SEALED_KEY_FILE
} from '../../../shared/fork/pairing-files'
import { ORCAD_LOCK_FILE_NAME } from '../../orcad/instance-lock/orcad-instance-lock'
import { readOrcadInstanceLockRecord } from '../../orcad/instance-lock/orcad-instance-lock-record'
import { orcadHostKeySealer, type HostKeySealer } from './rows-record-host-key'

const KEY_HEX = /^[0-9a-f]{64}$/

/** This start's key, or null when it could not be read; `previous` the key it replaced this start. */
export type RowsRecordKey = { key: Buffer | null; previous: Buffer | null }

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

/** One way this run opens a sealed copy; `host` when orcad's host key is what opens it. */
type Opener = { open: (sealed: Buffer) => string; host: boolean }

/** What seals the key in this run: the app's store, and orcad's host key beside it (BAD-1713). */
type Sealing = {
  store: SecretStore | null
  storeIsHost: boolean
  host: HostKeySealer | null
  openers: Opener[]
}

function sealing(dir: string): Sealing {
  const store = sealingStore()
  const storeIsHost = store?.describeSealing?.().kind === 'host-key'
  // Why: orcad's own store is the host key, so it needs no second copy of it.
  const host = storeIsHost ? null : orcadHostKeySealer(dir)
  const openers: Opener[] = []
  if (store) {
    openers.push({ open: (sealed) => store.decryptString(sealed), host: storeIsHost })
  }
  if (host) {
    openers.push({ open: host.open, host: true })
  }
  return { store, storeIsHost, host, openers }
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

function readOptional(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch (error) {
    if (missing(error)) {
      return null
    }
    throw error
  }
}

function parseKey(text: string): Buffer {
  const hex = text.trim()
  if (!KEY_HEX.test(hex)) {
    throw new Error('the key file is malformed')
  }
  return Buffer.from(hex, 'hex')
}

type KeptKey = { key: Buffer; hostCopy: boolean }

/** The kept key, null when no copy is there; throws when a copy is there but none opens this run. */
function readKey(dir: string, { openers }: Sealing): KeptKey | null {
  let unusable: Error | null = null
  for (const name of [ROWS_RECORD_SEALED_KEY_FILE, ROWS_RECORD_HOST_SEALED_KEY_FILE]) {
    const raw = readOptional(join(dir, name))
    if (!raw) {
      continue
    }
    for (const opener of openers) {
      try {
        return { key: parseKey(opener.open(raw)), hostCopy: opener.host }
      } catch (error) {
        unusable ??= error as Error
      }
    }
    unusable = new Error(
      `${name} is sealed by a store this run cannot open (the OS keychain of the desktop runtime, ` +
        `or a host key not on this host)${unusable ? `: ${unusable.message}` : ''}`
    )
  }
  if (unusable) {
    throw unusable
  }
  const plain = readOptional(join(dir, ROWS_RECORD_PLAIN_KEY_FILE))
  return plain ? { key: parseKey(plain.toString('utf8')), hostCopy: true } : null
}

/** Writes `content` whole, then links it in (the first wins) or, to `replace`, renames it over, so
 *  no reader sees half of it. */
function writeWhole(path: string, content: string | Buffer, replace = false): void {
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    writeFileSync(staging, content, { mode: 0o600 })
    if (replace) {
      renameSync(staging, path)
    } else {
      linkSync(staging, path)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
      throw error
    }
  } finally {
    rmSync(staging, { force: true })
  }
}

function createKey(dir: string, { store }: Sealing): void {
  const fresh = randomBytes(32).toString('hex')
  if (store) {
    writeWhole(join(dir, ROWS_RECORD_SEALED_KEY_FILE), store.encryptString(fresh))
  } else {
    writeWhole(join(dir, ROWS_RECORD_PLAIN_KEY_FILE), fresh)
  }
}

/** BAD-1724: orcad says it serves `dir` (its marker, written at each of its starts), or its
 *  instance lock there is its own (a start from before the marker). */
function orcadServes(dir: string): boolean {
  if (existsSync(join(dir, ROWS_RECORD_ORCAD_SERVES_FILE))) {
    return true
  }
  const lock = readOrcadInstanceLockRecord(join(dir, ORCAD_LOCK_FILE_NAME))
  // Why: a lock from before the desktop shared it has no role, and only orcad wrote those.
  return lock !== null && lock.role !== 'desktop'
}

/** orcad's run marks the data folder it serves, so the desktop runtime keeps a copy for it. */
function markOrcadServes(dir: string): void {
  try {
    if (!existsSync(join(dir, ROWS_RECORD_ORCAD_SERVES_FILE))) {
      writeWhole(join(dir, ROWS_RECORD_ORCAD_SERVES_FILE), `${new Date().toISOString()}\n`)
    }
  } catch (error) {
    console.error('[device-rows] Could not mark the data folder as served by orcad:', error)
  }
}

/** BAD-1713: a key only the OS keychain opens gets a copy under orcad's host key, for orcad. */
function shareWithHost(dir: string, { host }: Sealing, kept: KeptKey): void {
  if (!host || kept.hostCopy) {
    return
  }
  try {
    writeWhole(join(dir, ROWS_RECORD_HOST_SEALED_KEY_FILE), host.seal(kept.key.toString('hex')))
  } catch (error) {
    console.error('[device-rows] Could not share the key of the device rows records:', error)
  }
}

/** BAD-1724: a keychain key with a host copy where orcad serves no more: anyone who read orcad's
 *  host key file could open the copy, so a new key replaces it and the copy goes. The new key is
 *  on disk before the copy is removed, so a crash between leaves rows held, not the old key. */
function replaceKey(dir: string, store: SecretStore, old: Buffer): RowsRecordKey {
  const fresh = randomBytes(32)
  const sealed = store.encryptString(fresh.toString('hex'))
  writeWhole(join(dir, ROWS_RECORD_SEALED_KEY_FILE), sealed, true)
  rmSync(join(dir, ROWS_RECORD_HOST_SEALED_KEY_FILE), { force: true })
  return { key: fresh, previous: old }
}

function keepKey(dir: string, seal: Sealing, kept: KeptKey): RowsRecordKey {
  if (seal.store && !seal.storeIsHost && !kept.hostCopy && !orcadServes(dir)) {
    return existsSync(join(dir, ROWS_RECORD_HOST_SEALED_KEY_FILE))
      ? replaceKey(dir, seal.store, kept.key)
      : { key: kept.key, previous: null }
  }
  shareWithHost(dir, seal, kept)
  return { key: kept.key, previous: null }
}

function loadKey(dir: string): RowsRecordKey {
  try {
    const seal = sealing(dir)
    if (seal.storeIsHost) {
      // Why before the read: a key orcad cannot open yet gets a copy at the next desktop start.
      markOrcadServes(dir)
    }
    let kept = readKey(dir, seal)
    if (!kept) {
      createKey(dir, seal)
      kept = readKey(dir, seal)
    }
    return kept ? keepKey(dir, seal, kept) : { key: null, previous: null }
  } catch (error) {
    console.error('[device-rows] Could not read the key of the device rows records:', error)
    return { key: null, previous: null }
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
  /** The record to write now, or null to leave it. */
  write: Rows | null
}

export function checkRowsAtStart<T extends { deviceId: string }>(
  read: RowsRead | null,
  devices: readonly T[],
  { key, previous }: RowsRecordKey,
  fields: (row: T) => unknown[],
  name: (row: T) => string
): StartCheck<T> {
  if (!key) {
    return { held: [...devices], unvouched: true, write: null }
  }
  if (read?.version !== RECORD_VERSION) {
    // Why: an unkeyed record vouches for nobody; one with no key beside it is what a script writes.
    return { held: [...devices], unvouched: devices.length > 0, write: new Map() }
  }
  const signed = (row: T, by: Buffer): boolean =>
    read.rows.get(row.deviceId)?.fingerprint === keyedFingerprint(by, fields(row))
  const resigned = previous ? devices.filter((row) => signed(row, previous)) : []
  const held = devices.filter((row) => !signed(row, key) && !resigned.includes(row))
  if (resigned.length === 0) {
    return { held, unvouched: false, write: null }
  }
  // BAD-1724: the key was replaced this start; what the old one vouched for is signed again.
  const write: Rows = new Map(read.rows)
  for (const row of resigned) {
    write.set(row.deviceId, { name: name(row), fingerprint: keyedFingerprint(key, fields(row)) })
  }
  return { held, unvouched: false, write }
}

/** Tests: forget every key read, as a restart does. */
export function resetForkRowsRecordKeysForTests(): void {
  keys.clear()
}
