// Owner token (BAD-737, FORK.md): the hash of the one owner token, in fork-owner-token.json beside the
// settings (owner-only file mode). Minting replaces it, revoking deletes it; the token itself is
// returned once by mint and never written.
// BAD-1647: no synchronous fs. Mint and revoke run one at a time and answer only once the file has
// landed (durably), so a crash before then hands out no token and confirms no revoke. A check waits
// for every mint or revoke queued before it and reads again when one started during its read, so it
// never passes a token a revoke or a newer mint the caller already started has replaced.
// BAD-1729: the file is signed with the device rows records' key (keychain-sealed), so a script
// that writes its own token's hash there is refused. A file from before the key is signed once, at
// the first start with this build, and the key says so from then on (markOwnerTokenMigrated).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import { writeForkSecureFile } from '../secure-write/fork-secure-write'
import {
  FORK_OWNER_TOKEN_PREFIX,
  type ForkOwnerTokenMintResult,
  type ForkOwnerTokenStatus
} from '../../../shared/fork/owner-token'
import { OWNER_TOKEN_FILE } from '../../../shared/fork/owner-answer-files'
import {
  forkRowsRecordKey,
  keyedFingerprint,
  markOwnerTokenMigrated
} from '../device-approval/rows-record-key'

export { OWNER_TOKEN_FILE }

type TokenFile = { version: 1; sha256: string; createdAt: number; mac?: string }

const macOf = (key: Buffer, file: TokenFile): string =>
  keyedFingerprint(key, ['fork-owner-token', file.sha256, file.createdAt])

function digest(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

function parse(text: string | null): TokenFile | null {
  if (text === null) {
    return null
  }
  try {
    const raw = JSON.parse(text) as Partial<TokenFile>
    return typeof raw.sha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(raw.sha256) &&
      typeof raw.createdAt === 'number'
      ? {
          version: 1,
          sha256: raw.sha256,
          createdAt: raw.createdAt,
          ...(typeof raw.mac === 'string' ? { mac: raw.mac } : {})
        }
      : null
  } catch {
    // Why: an unreadable file authorizes nobody.
    return null
  }
}

export class OwnerTokenStore {
  private readonly path: string
  /** The last mint or revoke; each starts after the one before it has landed. */
  private writes: Promise<unknown> = Promise.resolve()
  /** Bumped when a mint or revoke starts, so a read that overlapped one is read again. */
  private changes = 0
  private adopting: Promise<void> | null = null

  constructor(private readonly userDataPath: string) {
    this.path = join(userDataPath, OWNER_TOKEN_FILE)
  }

  private async write(file: TokenFile, key: Buffer): Promise<void> {
    const signed = { ...file, mac: macOf(key, file) }
    await writeForkSecureFile(this.path, JSON.stringify(signed, null, 2), { durable: true })
  }

  /** BAD-1729, once per start, before any read or write: the file from before the key (unsigned)
   *  is signed and the key marked, or one signed with the key this start replaced is signed again. */
  adopt(): Promise<void> {
    this.adopting ??= (async () => {
      const { key, previous, ownerTokenMigrated } = forkRowsRecordKey(this.userDataPath)
      if (!key) {
        return
      }
      const file = parse(await readFile(this.path, 'utf8').catch(() => null))
      const unsigned = file && file.mac === undefined && !ownerTokenMigrated
      const replaced = file && previous && file.mac === macOf(previous, file)
      if (file && (unsigned || replaced)) {
        await this.write(file, key)
      }
      if (!ownerTokenMigrated) {
        markOwnerTokenMigrated(this.userDataPath)
      }
    })().catch((error: unknown) => {
      console.error('[owner-token] Could not sign the owner token file:', error)
    })
    return this.adopting
  }

  /** The file when it is signed with this start's key; anything else authorizes nobody. */
  private async read(): Promise<TokenFile | null> {
    await this.adopt()
    for (;;) {
      await this.writes.catch(() => {})
      const seen = this.changes
      const text = await readFile(this.path, 'utf8').catch(() => null)
      if (seen === this.changes) {
        const file = parse(text)
        const { key } = forkRowsRecordKey(this.userDataPath)
        return file && key && file.mac === macOf(key, file) ? file : null
      }
    }
  }

  private change<T>(task: () => Promise<T>): Promise<T> {
    this.changes += 1
    const run = this.writes
      .catch(() => {})
      .then(() => this.adopt())
      .then(task)
    this.writes = run
    return run
  }

  async status(): Promise<ForkOwnerTokenStatus> {
    const file = await this.read()
    return { exists: file !== null, createdAt: file?.createdAt ?? null }
  }

  /** A new token, replacing any earlier one; returned only once its hash is on disk. */
  mint(now = Date.now()): Promise<ForkOwnerTokenMintResult> {
    const token = `${FORK_OWNER_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    const file: TokenFile = { version: 1, sha256: digest(token).toString('hex'), createdAt: now }
    return this.change(async () => {
      const { key } = forkRowsRecordKey(this.userDataPath)
      if (!key) {
        throw new Error(
          'The owner token cannot be signed: the key of the device records could not be read this run.'
        )
      }
      await this.write(file, key)
      return { token, createdAt: now }
    })
  }

  /** Answers once the file is gone, so a revoke the caller saw cannot come back after a crash. */
  revoke(): Promise<boolean> {
    return this.change(async () => {
      const had = await readFile(this.path).then(
        () => true,
        () => false
      )
      await rm(this.path, { force: true })
      await bestEffortFsyncDirectory(dirname(this.path))
      return had
    })
  }

  /** Constant time over the digests, so the comparison says nothing about how close a guess was. */
  async verify(token: string): Promise<boolean> {
    const file = await this.read()
    if (!file) {
      return false
    }
    const expected = Buffer.from(file.sha256, 'hex')
    const given = digest(token)
    return given.length === expected.length && timingSafeEqual(given, expected)
  }
}

const stores = new Map<string, OwnerTokenStore>()

/** The one store of the data folder `userDataPath`, so the start's adoption and the RPC methods
 *  queue their writes on one line. */
export function ownerTokenStoreFor(userDataPath: string): OwnerTokenStore {
  let store = stores.get(userDataPath)
  if (!store) {
    store = new OwnerTokenStore(userDataPath)
    stores.set(userDataPath, store)
  }
  return store
}
