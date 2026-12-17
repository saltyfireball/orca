// Fork (BAD-1908, FORK.md "Cloud provider switch keeps bot connectors"): the one person's account on
// each cloud provider, per Orca profile. A provider switch (forkCloudProvider, BAD-1887) signs the
// same person in somewhere else, so links their bots made under the other provider's account stay
// theirs; a different account on the same provider is still someone else (D5).
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { currentForkCloudProvider } from '../stably-cloud/stably-cloud-source'

const LEDGER_FILE = 'fork-cloud-accounts.json'
/** Upstream Orca's sign-in, whatever its address (development builds can point it elsewhere). */
export const ORCA_CLOUD_SITE = 'orca'
/** Accounts linked before this build recorded a provider were all made on upstream Orca. */
const UNRECORDED_SITE = ORCA_CLOUD_SITE

/** profile id -> sign-in site -> that site's account (user id) for the profile's person. */
type Ledger = Record<string, Record<string, string>>

/** The origin of a sign-in service's address, or the address itself when it is not a URL. */
export function forkLoginOrigin(config: { apiBaseUrl: string }): string {
  try {
    return new URL(config.apiBaseUrl).origin
  } catch {
    return String(config.apiBaseUrl)
  }
}

/** The sign-in site an account comes from: upstream Orca as one site, each Blackfish login by origin. */
export function cloudSignInSite(loginOrigin: string): string {
  return currentForkCloudProvider() === 'blackfish' ? `blackfish:${loginOrigin}` : ORCA_CLOUD_SITE
}

function isLedger(value: unknown): value is Ledger {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every(
      (sites) =>
        typeof sites === 'object' &&
        sites !== null &&
        Object.values(sites).every((userId) => typeof userId === 'string')
    )
  )
}

async function loadLedger(path: string): Promise<Ledger> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return isLedger(parsed) ? parsed : {}
  } catch {
    // Missing or unreadable only loses provider switches: the guard then works as before them.
    return {}
  }
}

async function saveLedger(path: string, ledger: Ledger): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600 })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}

export type CloudAccountChange = {
  profileId: string
  site: string
  nextUserId: string
  currentUserId: string | null
}

/** The profile's accounts by site, with an account it is signed in to now that was never recorded. */
function profileAccounts(ledger: Ledger, change: CloudAccountChange): Record<string, string> {
  const accounts = { ...ledger[change.profileId] }
  if (change.currentUserId && !Object.values(accounts).includes(change.currentUserId)) {
    accounts[UNRECORDED_SITE] ??= change.currentUserId
  }
  return accounts
}

/**
 * Whether a link made under `owner` stays with the person when `change` commits: the owner is the
 * next account, or the person's account on another site, while the next account is that person's
 * on its own site (their recorded one, or their first there). An owner no site records is taken as
 * upstream Orca's, where every link was made before providers were recorded.
 */
export function samePersonOwner(
  ledger: Ledger,
  change: CloudAccountChange
): (owner: string) => boolean {
  const accounts = profileAccounts(ledger, change)
  const onSite = accounts[change.site]
  if (onSite !== undefined && onSite !== change.nextUserId) {
    // Another account on the same provider: another person, refused as before providers existed.
    return (owner) => owner === change.nextUserId
  }
  const siteOf = (owner: string): string =>
    Object.entries(accounts).find(([, userId]) => userId === owner)?.[0] ?? UNRECORDED_SITE
  return (owner) => owner === change.nextUserId || siteOf(owner) !== change.site
}

/** The ledger after a commit: the next account is the person's on its site, and the one before
 *  stays theirs. Another person on the same site starts over: the accounts recorded were someone
 *  else's. */
export function withCloudAccountChange(ledger: Ledger, change: CloudAccountChange): Ledger {
  const accounts = profileAccounts(ledger, change)
  const onSite = accounts[change.site]
  const kept = onSite === undefined || onSite === change.nextUserId ? accounts : {}
  return { ...ledger, [change.profileId]: { ...kept, [change.site]: change.nextUserId } }
}

/** The account service's side: the ledger read before a sign-in (the guard runs synchronously),
 *  what that sign-in's guard checked against, and the record once it committed. */
export class ForkCloudAccounts {
  private readonly ledgers = new Map<string, Ledger>()
  private pending: { path: string; change: CloudAccountChange } | null = null
  private saving: Promise<void> = Promise.resolve()

  constructor(private readonly userDataPath: () => string) {}

  private path(): string {
    return join(this.userDataPath(), LEDGER_FILE)
  }

  /** Before a sign-in: reads the ledger once per user data folder. */
  async ready(): Promise<void> {
    const path = this.path()
    if (!this.ledgers.has(path)) {
      const loaded = await loadLedger(path)
      if (!this.ledgers.has(path)) {
        this.ledgers.set(path, loaded)
      }
    }
  }

  /** For the guard on a sign-in about to commit. */
  samePerson(transition: {
    profileId: string
    nextUserId: string
    currentUserId: string | null
    loginOrigin: string
  }): (owner: string) => boolean {
    const path = this.path()
    const change: CloudAccountChange = {
      profileId: transition.profileId,
      site: cloudSignInSite(transition.loginOrigin),
      nextUserId: transition.nextUserId,
      currentUserId: transition.currentUserId
    }
    this.pending = { path, change }
    return samePersonOwner(this.ledgers.get(path) ?? {}, change)
  }

  /** After the sign-in returns; only a committed one is recorded. */
  settle(committed: boolean): Promise<void> {
    const pending = this.pending
    this.pending = null
    if (!pending || !committed) {
      return this.saving
    }
    const next = withCloudAccountChange(this.ledgers.get(pending.path) ?? {}, pending.change)
    this.ledgers.set(pending.path, next)
    this.saving = this.saving
      .then(() => saveLedger(pending.path, next))
      .catch((error: unknown) => {
        console.warn('[orca-account] Could not record the cloud provider account:', error)
      })
    return this.saving
  }
}
