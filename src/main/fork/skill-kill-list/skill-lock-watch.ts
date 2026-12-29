// BAD-2147: `npx skills` in a terminal passes no install gate, but it writes a lock file when it is
// done. A change to one runs the list's pass then, not at the next start or six-hour refresh.
import { unwatchFile, watchFile, type StatsListener } from 'node:fs'

const LOCK_POLL_MS = 2_000

export type SkillLockWatch = {
  /** Watches exactly these files, there yet or not; none stops watching. */
  set: (files: readonly string[]) => void
}

/** Reads each file's date, since a lock is replaced by rename and its folder may not exist yet. */
export function watchSkillLocks(changed: () => void, pollMs = LOCK_POLL_MS): SkillLockWatch {
  let watched = new Set<string>()
  const onStat: StatsListener = (now, before) => {
    if (now.mtimeMs !== before.mtimeMs || now.size !== before.size || now.ino !== before.ino) {
      changed()
    }
  }
  return {
    set: (files) => {
      const next = new Set(files)
      for (const file of watched) {
        if (!next.has(file)) {
          unwatchFile(file, onStat)
        }
      }
      for (const file of next) {
        if (!watched.has(file)) {
          watchFile(file, { persistent: false, interval: pollMs }, onStat)
        }
      }
      watched = next
    }
  }
}
