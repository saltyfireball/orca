// BAD-2358 (FORK.md "Backup of Orca's own state"): the encrypted file. AES-256-GCM from Node's own crypto
// over the whole archive, a new random nonce for each file, and the header as its associated data:
//   16 bytes   MAGIC
//   4 bytes    the header's length, big endian
//   header     JSON: format version, install, date, nonce, key check
//   archive    a gzipped tar, encrypted
//   16 bytes   the authentication tag
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual
} from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const MAGIC = Buffer.from('ORCA-STATE-BACK\n')
const FORMAT_VERSION = 1
const CIPHER = 'aes-256-gcm'
const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16
const MAX_HEADER_BYTES = 4096

const HeaderSchema = lazyZodSchema(() =>
  z.object({
    formatVersion: z.literal(FORMAT_VERSION),
    /** A random id of the install that wrote it, so two computers can share a folder. */
    installId: z.string().min(1).max(64),
    createdAt: z.number(),
    nonce: z.string(),
    /** Tells a wrong key from a damaged file; the tag is what proves the content. */
    keyCheck: z.string()
  })
)
type StateBackupHeader = z.infer<typeof HeaderSchema>

export class NewerBackupError extends Error {
  constructor() {
    super('This backup was made by a newer version of Orca. Update Orca, then restore it.')
  }
}

class WrongBackupKeyError extends Error {
  constructor() {
    super('This key does not open this backup. Nothing was changed.')
  }
}

export class DamagedBackupError extends Error {
  constructor() {
    super('This backup is damaged or was changed after it was made. Nothing was changed.')
  }
}

class NotABackupError extends Error {
  constructor() {
    super('This file is not an Orca backup.')
  }
}

export const newBackupKey = (): Buffer => randomBytes(KEY_BYTES)

/** As a person writes it down: 16 groups of 4. */
export const backupKeyText = (key: Buffer): string =>
  (key.toString('hex').toUpperCase().match(/.{4}/g) ?? []).join('-')

/** Null for anything but a whole key; spaces, dashes and case do not count. */
export function parseBackupKey(text: string): Buffer | null {
  const hex = text.replace(/[\s-]/g, '')
  return /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : null
}

const keyCheck = (key: Buffer): string =>
  createHmac('sha256', key).update('orca-state-backup/key-check').digest('hex').slice(0, 16)

/** Encrypts `archive` into a new file at `path`; answers the SHA-256 of what went in. */
export async function writeBackupFile(
  path: string,
  archive: NodeJS.ReadableStream,
  key: Buffer,
  source: { installId: string; createdAt: number },
  signal?: AbortSignal
): Promise<string> {
  const nonce = randomBytes(NONCE_BYTES)
  const header: StateBackupHeader = {
    formatVersion: FORMAT_VERSION,
    ...source,
    nonce: nonce.toString('hex'),
    keyCheck: keyCheck(key)
  }
  const json = Buffer.from(JSON.stringify(header))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(json.length)
  const head = Buffer.concat([MAGIC, length, json])
  const cipher = createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES }).setAAD(head)
  const hash = createHash('sha256')
  let started = false
  await pipeline(
    archive,
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk)
        const sealed = cipher.update(chunk)
        done(null, started ? sealed : Buffer.concat([head, sealed]))
        started = true
      },
      flush(done) {
        const last = cipher.final()
        done(null, Buffer.concat([...(started ? [] : [head]), last, cipher.getAuthTag()]))
      }
    }),
    createWriteStream(path, { flags: 'wx', mode: 0o600, flush: true }),
    { signal }
  )
  return hash.digest('hex')
}

async function readHead(
  path: string
): Promise<{ header: StateBackupHeader; head: Buffer; size: number }> {
  const file = await open(path, 'r')
  try {
    const start = Buffer.alloc(MAGIC.length + 4)
    const { bytesRead } = await file.read(start, 0, start.length, 0)
    if (bytesRead < start.length || !start.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new NotABackupError()
    }
    const length = start.readUInt32BE(MAGIC.length)
    if (length > MAX_HEADER_BYTES) {
      throw new DamagedBackupError()
    }
    const json = Buffer.alloc(length)
    await file.read(json, 0, length, start.length)
    return {
      header: parseHeader(json),
      head: Buffer.concat([start, json]),
      size: (await file.stat()).size
    }
  } finally {
    await file.close()
  }
}

function parseHeader(json: Buffer): StateBackupHeader {
  let raw: unknown
  try {
    raw = JSON.parse(json.toString('utf8'))
  } catch {
    throw new DamagedBackupError()
  }
  const version = z.object({ formatVersion: z.number() }).safeParse(raw)
  if (version.success && version.data.formatVersion > FORMAT_VERSION) {
    throw new NewerBackupError()
  }
  const header = HeaderSchema.safeParse(raw)
  if (!header.success) {
    throw new DamagedBackupError()
  }
  return header.data
}

/** What the file says of itself, read without the key. */
export async function readBackupHeader(path: string): Promise<StateBackupHeader> {
  return (await readHead(path)).header
}

/** Decrypts to `target`, or to nowhere to check the file; answers the SHA-256 of what came out. Nothing
 *  in `target` may be used before this resolves: the tag is read last. */
export async function openBackupFile(
  path: string,
  key: Buffer,
  target: string | null,
  signal?: AbortSignal
): Promise<string> {
  const { header, head, size } = await readHead(path)
  if (
    !timingSafeEqual(
      Buffer.from(keyCheck(key)),
      Buffer.from(header.keyCheck.padEnd(16).slice(0, 16))
    )
  ) {
    throw new WrongBackupKeyError()
  }
  const end = size - TAG_BYTES
  const nonce = Buffer.from(header.nonce, 'hex')
  if (end < head.length || nonce.length !== NONCE_BYTES) {
    throw new DamagedBackupError()
  }
  const tag = Buffer.alloc(TAG_BYTES)
  const file = await open(path, 'r')
  try {
    await file.read(tag, 0, TAG_BYTES, end)
  } finally {
    await file.close()
  }
  const decipher = createDecipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES })
    .setAAD(head)
    .setAuthTag(tag)
  const hash = createHash('sha256')
  await pipeline(
    // `end` is inclusive; an empty archive has no byte to read.
    createReadStream(path, { start: head.length, end: Math.max(head.length, end - 1) }),
    new Transform({
      transform: (chunk: Buffer, _encoding, done) => done(null, decipher.update(chunk)),
      flush(done) {
        try {
          done(null, decipher.final())
        } catch {
          done(new DamagedBackupError())
        }
      }
    }),
    new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk)
        done(null, chunk)
      }
    }),
    target === null
      ? new Writable({ write: (_chunk, _encoding, done) => done() })
      : createWriteStream(target, { flags: 'wx', mode: 0o600 }),
    { signal }
  )
  return hash.digest('hex')
}
