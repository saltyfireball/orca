// BAD-1676 (FORK.md "The device file needs a person too"): the key the records of device and share
// rows sign their entries with (HMAC-SHA256), so a script that writes a row and its record entry
// cannot vouch for it without the key. 32 random bytes, sealed by the OS keychain (or orcad's host
// key) through the app's secret store where one seals; where nothing seals, a plain owner-only file,
// which a script that reads it can still use (said in FORK.md). BAD-1713: where orcad's host key is
// on the host, a keychain-sealed key also gets a copy under it, so Electron and orcad serving the
// same data folder read one key. A key that cannot be read or unsealed this run gives no key: every
// row is held and no record is written. Read once per start for each data folder. Keep electron out of this file: orcad loads it.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  ROWS_RECORD_HOST_SEALED_KEY_FILE,
  ROWS_RECORD_PLAIN_KEY_FILE,
  ROWS_RECORD_SEALED_KEY_FILE
} from '../../../shared/fork/pairing-files'
import { orcadHostKeySealer, type HostKeySealer } from './rows-record-host-key'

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

/** One way this run opens a sealed copy; `host` when orcad's host key is what opens it. */
type Opener = { open: (sealed: Buffer) => string; host: boolean }

/** What seals the key in this run: the app's store, and orcad's host key beside it (BAD-1713). */
type Sealing = { store: SecretStore | null; host: HostKeySealer | null; openers: Opener[] }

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
  return { store, host, openers }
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

/** Writes `content` whole, then links it in, so no reader sees half of it and the first wins. */
function writeOnce(path: string, content: string | Buffer): boolean {
  const staging = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.staging`
  try {
    writeFileSync(staging, content, { mode: 0o600 })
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

function createKey(dir: string, { store }: Sealing): boolean {
  const fresh = randomBytes(32).toString('hex')
  return store
    ? writeOnce(join(dir, ROWS_RECORD_SEALED_KEY_FILE), store.encryptString(fresh))
    : writeOnce(join(dir, ROWS_RECORD_PLAIN_KEY_FILE), fresh)
}

/** BAD-1713: a key only the OS keychain opens gets a copy under orcad's host key, for orcad. */
function shareWithHost(dir: string, { host }: Sealing, kept: KeptKey): void {
  if (!host || kept.hostCopy) {
    return
  }
  try {
    writeOnce(join(dir, ROWS_RECORD_HOST_SEALED_KEY_FILE), host.seal(kept.key.toString('hex')))
  } catch (error) {
    console.error('[device-rows] Could not share the key of the device rows records:', error)
  }
}

function loadKey(dir: string): RowsRecordKey {
  try {
    const seal = sealing(dir)
    const kept = readKey(dir, seal)
    if (kept) {
      shareWithHost(dir, seal, kept)
      return { key: kept.key, created: false }
    }
    const created = createKey(dir, seal)
    const made = readKey(dir, seal)
    if (made) {
      shareWithHost(dir, seal, made)
    }
    return { key: made?.key ?? null, created }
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
