// BAD-1865 (FORK.md "Agent CLI releases wait a day", Orca's own copies): Orca's managed copy of an
// agent CLI that follows its latest release updates itself to a release only once this host first
// saw it 24 hours ago, as BAD-1817 does for the copy the person installed. The time is kept beside
// the copy's release folder (launch reclaim deletes unknown names inside it), so it survives a
// restart. A person's Update, and a copy kept at the version this build pins, install at once:
// neither reaches this wait.
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { writeDurableSecureJsonFile } from '../../../shared/secure-storage/secure-file-async-write'
import type { ManagedRuntime } from '../../node-runtime/managed-runtime-release'
import { FORK_RELEASE_WAIT_MS, forkNoteReleaseSeen } from './release-first-seen'

// Release names the managed runtimes publish (1.2.3, 2026.11.17, 1.2.3-beta.1).
const RELEASE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

const ledgerSchema = lazyZodSchema(() => z.record(z.string().max(64), z.int().nonnegative()))

export type ForkManagedRuntimeWaiting = { version: string; installAt: number }

const chains = new Map<string, Promise<unknown>>()

/** Beside the release root, like the pinned record (`autoUpdateRecordFile`). */
export function forkManagedRuntimeLedgerFile(root: string): string {
  return join(dirname(root), `.${basename(root)}-fork-release-first-seen.json`)
}

async function readSeen(file: string): Promise<Record<string, number>> {
  try {
    return ledgerSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      console.warn('[managed-runtime] First-seen record unreadable; starting it again', error)
    }
    return {}
  }
}

function serialized<T>(file: string, task: () => Promise<T>): Promise<T> {
  const next = (chains.get(file) ?? Promise.resolve()).then(task, task)
  const tail = next.catch(() => {})
  chains.set(file, tail)
  void tail.then(() => chains.get(file) === tail && chains.delete(file))
  return next
}

/** Hook in managed-runtime-auto-updater.ts (installIfBehind, the latest-release branch): records
 *  when this host first saw `release` and answers whether a day has passed since. */
export function forkManagedRuntimeReleaseWaited(
  root: string,
  release: string,
  installed: string,
  now = Date.now()
): Promise<boolean> {
  if (!RELEASE.test(release)) {
    // A release name no record can hold is never installed automatically; Update still installs it.
    return Promise.resolve(false)
  }
  const file = forkManagedRuntimeLedgerFile(root)
  return serialized(file, async () => {
    const noted = forkNoteReleaseSeen(await readSeen(file), release, installed, now, (version) =>
      RELEASE.test(version)
    )
    if (noted.changed) {
      // A write that fails keeps the wait: the next check records the version again.
      await writeDurableSecureJsonFile(file, noted.seen).catch(() => false)
    }
    return noted.waited
  })
}

/** Hook in managed-runtime-installation.ts (readInstalledFacts): the release Orca's copy still
 *  waits on and when it installs, for a copy that follows its latest release and is behind it. */
export async function forkManagedRuntimeWaiting(
  root: string,
  runtime: Pick<ManagedRuntime, 'refreshPin' | 'updatesToPin'>,
  enabled: boolean,
  copy: {
    source: 'managed' | 'external' | null
    installedVersion: string | null
    installedCurrent: boolean
    pin: { version: string } | null
  },
  now = Date.now()
): Promise<{ forkWaiting?: ForkManagedRuntimeWaiting }> {
  const version = copy.pin?.version
  if (
    !runtime.refreshPin ||
    runtime.updatesToPin ||
    !enabled ||
    copy.source !== 'managed' ||
    copy.installedVersion === null ||
    copy.installedCurrent ||
    version === undefined
  ) {
    return {}
  }
  const file = forkManagedRuntimeLedgerFile(root)
  const first = (await serialized(file, () => readSeen(file)))[version]
  const installAt = first === undefined ? undefined : first + FORK_RELEASE_WAIT_MS
  return installAt !== undefined && installAt > now ? { forkWaiting: { version, installAt } } : {}
}
