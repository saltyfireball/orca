// BAD-2181 (FORK.md "Completion contract"): how long a pull request with no check at all may still get
// its first one. Counted from when the branch reached GitHub, or the pull request opened if later (or
// merged, BAD-2232: the push to the base branch can start checks on the same commit);
// where git kept no record of the push, from Orca's first look at that commit.
import type { PrChecksPort } from './pr-checks'

/** The goal loop's own wait for a first check (GOAL_PR_SETTLE_MS). */
export const CHECKS_START_MS = 2 * 60_000
const LOOKS_KEPT = 200

/** The first look at each commit with no check, oldest first. A restart only waits again. */
const firstLooks = new Map<string, number>()

function firstLook(key: string, now: number): number {
  const at = firstLooks.get(key) ?? now
  firstLooks.set(key, at)
  const oldest = firstLooks.keys().next().value
  if (firstLooks.size > LOOKS_KEPT && oldest !== undefined) {
    firstLooks.delete(oldest)
  }
  return at
}

/** When this workspace's copy of the pushed branch moved to `head`, from its reflog; else null. */
async function pushedAt(port: PrChecksPort, head: string, branch: string): Promise<number | null> {
  try {
    const refs = (
      await port.git([
        'for-each-ref',
        `--points-at=${head}`,
        '--format=%(refname)',
        `refs/remotes/*/${branch}`
      ])
    )
      .split('\n')
      .filter((ref) => ref.startsWith('refs/remotes/'))
    const times: number[] = []
    for (const ref of refs) {
      const entry = await port.git(['log', '-g', '-1', '--date=unix', '--format=%gd', ref, '--'])
      const seconds = Number(/@\{(\d+)\}/u.exec(entry)?.[1])
      if (seconds > 0) {
        times.push(seconds * 1000)
      }
    }
    return times.length > 0 ? Math.max(...times) : null
  } catch {
    return null
  }
}

/** True while a commit with no check was pushed too recently to say none will start. */
export async function checksMayStillStart(
  port: PrChecksPort,
  pr: { number: number; head: string; branch: string; openedAt: string }
): Promise<boolean> {
  const now = Date.now()
  const seen = firstLook(`${pr.number}:${pr.head}:${pr.openedAt}`, now)
  if (now - seen >= CHECKS_START_MS) {
    return false
  }
  const pushed = pr.branch ? await pushedAt(port, pr.head, pr.branch) : null
  const opened = Date.parse(pr.openedAt)
  const since = pushed === null || Number.isNaN(opened) ? seen : Math.max(pushed, opened)
  return now - since < CHECKS_START_MS
}
