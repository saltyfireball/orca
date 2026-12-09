// BAD-1624 (FORK.md "Fleet view"): which owner's message released which hard-gated ask, so one
// message releases one ask. Kept in fork-owner-quote-uses.json beside the settings (owner-only
// file mode), so a restart does not let an old yes release a second ask.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

export const OWNER_QUOTE_USES_FILE = 'fork-owner-quote-uses.json'
const KEEP = 2000

type Use = { message: string; ask: string; label: string; at: number }

/** The ask an owner's message settles: a key that stays the same on a retry, and how it reads. */
export type OwnerQuoteAsk = { key: string; label: string }

export class OwnerQuoteUses {
  private uses: Use[] | null = null

  constructor(private readonly path: string) {}

  private load(): Use[] {
    if (this.uses) {
      return this.uses
    }
    try {
      const raw = existsSync(this.path)
        ? (JSON.parse(readFileSync(this.path, 'utf8')) as { uses?: unknown })
        : null
      this.uses = Array.isArray(raw?.uses)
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
      this.uses = []
    }
    return this.uses
  }

  /** The other ask `message` already released, or null after recording it for `ask`. A message
   *  that names `ask` (`named`) may release it too. Synchronous, so two answers cannot both pass. */
  claim(message: string, ask: OwnerQuoteAsk, named: boolean, now = Date.now()): string | null {
    const uses = this.load()
    const mine = uses.filter((use) => use.message === message)
    if (mine.some((use) => use.ask === ask.key)) {
      return null
    }
    const other = mine.find((use) => use.ask !== ask.key)
    if (other && !named) {
      return other.label
    }
    uses.push({ message, ask: ask.key, label: ask.label, at: now })
    if (uses.length > KEEP) {
      uses.splice(0, uses.length - KEEP)
    }
    writeDurableSecureJsonFile(this.path, { version: 1, uses })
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
