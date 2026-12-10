// Owner token (BAD-737, FORK.md): the hash of the one owner token, in fork-owner-token.json beside the
// settings (owner-only file mode). Minting replaces it, revoking deletes it; the token itself is
// returned once by mint and never written.
// BAD-1647: no synchronous fs. Mint and revoke run one at a time and answer only once the file has
// landed (durably), so a crash before then hands out no token and confirms no revoke. A check waits
// for every mint or revoke queued before it and reads again when one started during its read, so it
// never passes a token a revoke or a newer mint the caller already started has replaced.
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

export { OWNER_TOKEN_FILE }

type TokenFile = { version: 1; sha256: string; createdAt: number }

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
      ? { version: 1, sha256: raw.sha256, createdAt: raw.createdAt }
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

  constructor(userDataPath: string) {
    this.path = join(userDataPath, OWNER_TOKEN_FILE)
  }

  private async read(): Promise<TokenFile | null> {
    for (;;) {
      await this.writes.catch(() => {})
      const seen = this.changes
      const text = await readFile(this.path, 'utf8').catch(() => null)
      if (seen === this.changes) {
        return parse(text)
      }
    }
  }

  private change<T>(task: () => Promise<T>): Promise<T> {
    this.changes += 1
    const run = this.writes.catch(() => {}).then(task)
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
      await writeForkSecureFile(this.path, JSON.stringify(file, null, 2), { durable: true })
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
