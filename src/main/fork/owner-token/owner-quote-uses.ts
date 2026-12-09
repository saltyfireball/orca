// BAD-1624 (FORK.md "Fleet view"): which owner's message released which hard-gated ask, so one
// message releases one ask. Kept in fork-owner-quote-uses.json beside the settings (owner-only
// file mode), so a restart does not let an old yes release a second ask.
// BAD-1647: no synchronous fs. The record is read once into memory; a claim decides there in one
// turn (so two answers cannot both pass) and passes only once a write queued after its decision has
// landed on disk (durably), so a crash before then has released nothing it could release again.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeSecureFileAsync } from '../../../shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

export const OWNER_QUOTE_USES_FILE = 'fork-owner-quote-uses.json'
const KEEP = 2000

type Use = { message: string; ask: string; label: string; at: number }

/** The ask an owner's message settles: a key that stays the same on a retry, and how it reads. */
export type OwnerQuoteAsk = { key: string; label: string }

function parse(text: string | null): Use[] {
  if (text === null) {
    return []
  }
  try {
    const raw = JSON.parse(text) as { uses?: unknown }
    return Array.isArray(raw?.uses)
      ? raw.uses.filter(
          (use): use is Use =>
            typeof use?.message === 'string' &&
            typeof use?.ask === 'string' &&
            typeof use?.label === 'string' &&
            typeof use?.at === 'number'
        )
      : []
  } catch {
    // Why: an unreadable record keeps nothing; the newer-than-the-ask check still holds.
    return []
  }
}

export class OwnerQuoteUses {
  private loaded: Promise<Use[]> | null = null
  /** The last write; each starts after the one before it and writes the whole record as it is then. */
  private saving: Promise<unknown> = Promise.resolve()

  constructor(private readonly path: string) {}

  private load(): Promise<Use[]> {
    this.loaded ??= readFile(this.path, 'utf8').then(parse, () => parse(null))
    return this.loaded
  }

  private save(uses: Use[]): Promise<unknown> {
    const run = this.saving
      .catch(() => {})
      .then(() =>
        writeSecureFileAsync(this.path, JSON.stringify({ version: 1, uses }, null, 2), {
          durable: true
        })
      )
    this.saving = run
    return run
  }

  /** The other ask `message` already released, or null after recording it for `ask`. A message
   *  that names `ask` (`named`) may release it too. Decided in one turn after the load, so two
   *  answers cannot both pass; a pass waits for the record to land, and a failed write refuses. */
  async claim(
    message: string,
    ask: OwnerQuoteAsk,
    named: boolean,
    now = Date.now()
  ): Promise<string | null> {
    const uses = await this.load()
    const mine = uses.filter((use) => use.message === message)
    if (!mine.some((use) => use.ask === ask.key)) {
      const other = mine.find((use) => use.ask !== ask.key)
      if (other && !named) {
        return other.label
      }
      uses.push({ message, ask: ask.key, label: ask.label, at: now })
      if (uses.length > KEEP) {
        uses.splice(0, uses.length - KEEP)
      }
    }
    // Why also on a retry of the same ask: the first claim's write may not have landed yet.
    await this.save(uses)
    return null
  }
}

let defaultUses: OwnerQuoteUses | null = null
let defaultPath = ''

export function ownerQuoteUses(): OwnerQuoteUses {
  const path = join(getProfileUserDataPath(), OWNER_QUOTE_USES_FILE)
  if (!defaultUses || defaultPath !== path) {
    defaultUses = new OwnerQuoteUses(path)
    defaultPath = path
  }
  return defaultUses
}

/** Tests: forget the record in memory, as a restart does. */
export function resetOwnerQuoteUsesForTests(): void {
  defaultUses = null
}
