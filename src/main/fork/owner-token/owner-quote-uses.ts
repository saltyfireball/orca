// BAD-1624 (FORK.md "Fleet view"): which owner's message released which hard-gated ask, so one
// message releases one ask. Kept in fork-owner-quote-uses.json beside the settings (owner-only
// file mode), so a restart does not let an old yes release a second ask.
// BAD-1647: no synchronous fs. The record is read once into memory; a claim decides there in one
// turn (so two answers cannot both pass) and passes only once a write queued after its decision has
// landed on disk (durably), so a crash before then has released nothing it could release again.
// BAD-1679: a missing or unreadable record releases nothing it may have held: every owner's message
// older than this start counts as used (`since`, kept in the record from then on), so only a newer
// message, or one that names its ask, releases one. The command guards refuse a write of the file.
// BAD-1729: the record is signed with the device rows records' key (keychain-sealed); one that is
// not (a script's rewrite, valid JSON or not) counts as lost the same way.
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeForkSecureFile } from '../secure-write/fork-secure-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { OWNER_QUOTE_USES_FILE } from '../../../shared/fork/owner-answer-files'
import {
  forkRowsRecordKey,
  keyedFingerprint,
  type RowsRecordKey
} from '../device-approval/rows-record-key'

export { OWNER_QUOTE_USES_FILE }

const KEEP = 2000

type Use = { message: string; ask: string; label: string; at: number }

/** The ask an owner's message settles: a key that stays the same on a retry, and how it reads. */
export type OwnerQuoteAsk = { key: string; label: string }

/** What the record holds; `since` is when it was last found lost: no message older than that
 *  releases an ask it does not name. */
type Loaded = { uses: Use[]; since: number }

/** Why a claim is refused: the message released another ask, or it is older than a lost record. */
export type OwnerQuoteClaimRefusal = { used: string } | { lostAt: number }

const macOf = (key: Buffer, since: unknown, uses: unknown): string =>
  keyedFingerprint(key, ['fork-owner-quote-uses', since, uses])

function parse(text: string | null, startedAt: number, { key, previous }: RowsRecordKey): Loaded {
  if (text === null) {
    return { uses: [], since: startedAt }
  }
  try {
    const raw = JSON.parse(text) as { uses?: unknown; since?: unknown; mac?: unknown }
    const signed = [key, previous].some(
      (by) => by !== null && raw?.mac === macOf(by, raw.since, raw.uses)
    )
    if (!Array.isArray(raw?.uses) || !signed) {
      return { uses: [], since: startedAt }
    }
    return {
      uses: raw.uses.filter(
        (use): use is Use =>
          typeof use?.message === 'string' &&
          typeof use?.ask === 'string' &&
          typeof use?.label === 'string' &&
          typeof use?.at === 'number'
      ),
      since: typeof raw.since === 'number' && Number.isFinite(raw.since) ? raw.since : 0
    }
  } catch {
    // Why: an unreadable record may have held any message; count all older than this start used.
    return { uses: [], since: startedAt }
  }
}

export class OwnerQuoteUses {
  private loaded: Promise<Loaded> | null = null
  /** The last write; each starts after the one before it and writes the whole record as it is then. */
  private saving: Promise<unknown> = Promise.resolve()

  /** @param startedAt when this process started: a record lost before it counts older messages used. */
  constructor(
    private readonly path: string,
    private readonly startedAt: number
  ) {}

  private load(): Promise<Loaded> {
    this.loaded ??= readFile(this.path, 'utf8').then(
      (text) => parse(text, this.startedAt, forkRowsRecordKey(dirname(this.path))),
      () => parse(null, this.startedAt, forkRowsRecordKey(dirname(this.path)))
    )
    return this.loaded
  }

  private save({ uses, since }: Loaded): Promise<unknown> {
    const run = this.saving
      .catch(() => {})
      .then(() => {
        const { key } = forkRowsRecordKey(dirname(this.path))
        const mac = key ? macOf(key, since, uses) : undefined
        const record = { version: 1, since, uses, mac }
        return writeForkSecureFile(this.path, JSON.stringify(record, null, 2), { durable: true })
      })
    this.saving = run
    return run
  }

  /** Why `message` (typed at `messageAt`) may not release `ask`, or null after recording it. It is
   *  refused when it released another ask, or is older than a lost record (BAD-1679), unless it
   *  names `ask` (`named`). Decided in one turn after the load, so two answers cannot both pass; a
   *  pass waits for the record to land, and a failed write refuses. */
  async claim(
    message: string,
    ask: OwnerQuoteAsk,
    named: boolean,
    messageAt: number,
    now = Date.now()
  ): Promise<OwnerQuoteClaimRefusal | null> {
    const record = await this.load()
    const { uses } = record
    const mine = uses.filter((use) => use.message === message)
    if (!mine.some((use) => use.ask === ask.key)) {
      const other = mine.find((use) => use.ask !== ask.key)
      if (other && !named) {
        return { used: other.label }
      }
      if (messageAt <= record.since && !named) {
        return { lostAt: record.since }
      }
      uses.push({ message, ask: ask.key, label: ask.label, at: now })
      if (uses.length > KEEP) {
        uses.splice(0, uses.length - KEEP)
      }
    }
    // Why also on a retry of the same ask: the first claim's write may not have landed yet.
    await this.save(record)
    return null
  }
}

let defaultUses: OwnerQuoteUses | null = null
let defaultPath = ''
/** When this process started; a test sets it to stand for a restart at that time. */
let startedAt = performance.timeOrigin

export function ownerQuoteUses(): OwnerQuoteUses {
  const path = join(getProfileUserDataPath(), OWNER_QUOTE_USES_FILE)
  if (!defaultUses || defaultPath !== path) {
    defaultUses = new OwnerQuoteUses(path, startedAt)
    defaultPath = path
  }
  return defaultUses
}

/** Tests: forget the record in memory, as a restart at `at` does (default: no older message is
 *  held back by a lost record). */
export function resetOwnerQuoteUsesForTests(at = 0): void {
  defaultUses = null
  startedAt = at
}
