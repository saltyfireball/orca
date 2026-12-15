// BAD-1817 (FORK.md "Agent CLI releases wait a day"): an automatic agent CLI update installs a
// release only once this host first saw it 24 hours ago, so a broken or pulled release does not
// reach every connected host within the hour. The time is this host's own, kept in the profile
// folder across restarts, never a date from the release feed. A person's Update installs at once
// (that path never runs admission), and a release replaced within the day starts the newer one's
// own wait, so it is never installed automatically.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

export const FORK_AGENT_CLI_RELEASE_WAIT_MS = 24 * 60 * 60_000
const MAX_VERSIONS = 16
// A first-seen time this far ahead of the clock means the clock went back: the wait starts again.
const CLOCK_SKEW_MS = 5 * 60_000
const VERSION = /^\d+\.\d+\.\d+$/

const ledgerSchema = lazyZodSchema(() =>
  z.record(z.string().max(32), z.record(z.string().max(64), z.int().nonnegative()))
)
type Ledger = Record<string, Record<string, number>>

let chain: Promise<unknown> = Promise.resolve()

function ledgerPath(): string {
  return join(getProfileUserDataPath(), 'fork-agent-cli-release-first-seen.json')
}

async function readLedger(): Promise<Ledger> {
  try {
    return ledgerSchema.parse(JSON.parse(await readFile(ledgerPath(), 'utf8')))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      console.warn('[agent-cli-update] First-seen ledger unreadable; starting it again', error)
    }
    return {}
  }
}

function serialized<T>(task: () => Promise<T>): Promise<T> {
  const next = chain.then(task, task)
  chain = next.catch(() => {})
  return next
}

/** Hook in agent-cli-auto-update-admission.ts: records when this host first saw `release` and
 *  answers whether a day has passed since. Versions at or below `installed` are forgotten. */
export function forkAgentCliReleaseWaited(
  agent: string,
  release: string,
  installed: string,
  now = Date.now()
): Promise<boolean> {
  if (!VERSION.test(release)) {
    return Promise.resolve(false)
  }
  return serialized(async () => {
    const ledger = await readLedger()
    const seen = { ...ledger[agent] }
    let changed = false
    for (const version of Object.keys(seen)) {
      if (!VERSION.test(version) || compareAppVersions(version, installed) <= 0) {
        delete seen[version]
        changed = true
      }
    }
    const first = seen[release]
    if (first === undefined || first > now + CLOCK_SKEW_MS) {
      seen[release] = now
      changed = true
    }
    const kept = Object.entries(seen)
      .sort(([a], [b]) => compareAppVersions(b, a))
      .slice(0, MAX_VERSIONS)
    if (changed) {
      // A write that fails keeps the wait: the next check records the version again.
      await writeDurableSecureJsonFile(ledgerPath(), {
        ...ledger,
        [agent]: Object.fromEntries(kept)
      }).catch(() => false)
    }
    return now - seen[release] >= FORK_AGENT_CLI_RELEASE_WAIT_MS
  })
}

/** The newest release this host is still waiting on, for the settings row. */
export async function forkAgentCliReleaseWaiting(
  agent: string,
  now = Date.now()
): Promise<{ version: string; installAt: number } | undefined> {
  const seen = (await serialized(readLedger))[agent] ?? {}
  const [newest] = Object.entries(seen)
    .filter(([version]) => VERSION.test(version))
    .sort(([a], [b]) => compareAppVersions(b, a))
  if (!newest) {
    return undefined
  }
  const installAt = newest[1] + FORK_AGENT_CLI_RELEASE_WAIT_MS
  return installAt > now ? { version: newest[0], installAt } : undefined
}

/** Hook in agent-cli-consent.ts: the consent read names the release a host on auto still waits on. */
export async function forkAgentCliConsentWaiting<T extends { effective: string }>(
  consent: T
): Promise<T & { forkWaiting?: { version: string; installAt: number } }> {
  const waiting =
    consent.effective === 'auto'
      ? await forkAgentCliReleaseWaiting('claude').catch(() => undefined)
      : undefined
  return waiting ? { ...consent, forkWaiting: waiting } : consent
}
