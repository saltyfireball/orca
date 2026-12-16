// BAD-1817, BAD-1865: the first-seen bookkeeping both waits share (the agent CLI the person
// installed, and Orca's own managed copies). A release counts from when this host first saw it,
// by this host's clock; a first-seen time ahead of the clock means the clock went back and the
// wait starts again; releases at or below the installed one are forgotten.
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'

export const FORK_RELEASE_WAIT_MS = 24 * 60 * 60_000
const MAX_VERSIONS = 16
// A first-seen time this far ahead of the clock means the clock went back: the wait starts again.
const CLOCK_SKEW_MS = 5 * 60_000

/** Versions that compare as versions; anything else is forgotten only once it is the installed one. */
function atOrBelow(version: string, installed: string): boolean {
  return (
    version === installed ||
    (isValidAppVersion(version) &&
      isValidAppVersion(installed) &&
      compareAppVersions(version, installed) <= 0)
  )
}

/** Records `release` in `seen` and answers whether a day has passed since this host first saw it. */
export function forkNoteReleaseSeen(
  seen: Readonly<Record<string, number>>,
  release: string,
  installed: string,
  now: number,
  keep: (version: string) => boolean
): { seen: Record<string, number>; changed: boolean; waited: boolean } {
  const next = { ...seen }
  let changed = false
  for (const version of Object.keys(next)) {
    if (!keep(version) || atOrBelow(version, installed)) {
      delete next[version]
      changed = true
    }
  }
  const first = next[release]
  if (first === undefined || first > now + CLOCK_SKEW_MS) {
    next[release] = now
    changed = true
  }
  const kept = Object.entries(next)
    .sort(([a], [b]) => compareAppVersions(b, a))
    .slice(0, MAX_VERSIONS)
  return {
    seen: Object.fromEntries(kept),
    changed: changed || kept.length !== Object.keys(next).length,
    waited: now - next[release] >= FORK_RELEASE_WAIT_MS
  }
}
