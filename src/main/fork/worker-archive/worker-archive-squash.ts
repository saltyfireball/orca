// Worker archive (FORK.md, BAD-1031): a branch whose commits are on no base by patch can still have
// landed. A squash merge makes one new commit, and a pull request often carries more commits after
// the worker's own. The branch counts as landed when every file it changed has the same content on
// a base, when the whole branch is one patch already on a base, or when merged pull requests of the
// branch hold every commit the base lacks (per gh). Anything else stays unlanded.
import {
  isSquashMerged,
  readBasePatchIds,
  tryGit,
  type LostWorkGit
} from '../lost-work/lost-work-git'
import type { WorkerCleanupGh } from '../worker-cleanup/worker-cleanup-git'
import type { WorkerWorkspaceLanding } from '../../../shared/fork/worker-archive'

/** How far back on a base a squash commit is looked for. */
const SQUASH_LOOKBACK = 300

/** Every file the branch changed since it left `base` has the same content on `base`. */
async function filesEqualBase(
  git: LostWorkGit,
  cwd: string,
  base: string,
  signal?: AbortSignal
): Promise<boolean> {
  const mergeBase = (await tryGit(git, ['merge-base', base, 'HEAD'], { cwd, signal }))?.trim()
  if (!mergeBase) {
    return false
  }
  const changed = await tryGit(git, ['diff', '--name-only', '-z', mergeBase, 'HEAD'], {
    cwd,
    signal
  })
  const files = (changed ?? '').split('\0').filter(Boolean)
  if (files.length === 0) {
    return false
  }
  // `diff --quiet` exits 1 on a difference, which tryGit reads as null.
  const same = await tryGit(git, ['diff', '--quiet', base, 'HEAD', '--', ...files], {
    cwd,
    signal
  })
  return same !== null
}

/** The commits of merged pull requests whose head is `branch`; null when gh cannot say. */
async function mergedPullRequestCommits(
  gh: WorkerCleanupGh,
  cwd: string,
  branch: string,
  signal?: AbortSignal
): Promise<Set<string> | null> {
  try {
    const out = await gh(
      ['pr', 'list', '--head', branch, '--state', 'merged', '--json', 'commits', '--limit', '5'],
      { cwd, signal }
    )
    const parsed: unknown = JSON.parse(out)
    if (!Array.isArray(parsed)) {
      return null
    }
    const oids = new Set<string>()
    for (const pr of parsed) {
      const commits: unknown = typeof pr === 'object' && pr !== null ? pr.commits : null
      for (const commit of Array.isArray(commits) ? commits : []) {
        const oid: unknown = typeof commit === 'object' && commit !== null ? commit.oid : null
        if (typeof oid === 'string') {
          oids.add(oid.toLowerCase())
        }
      }
    }
    return oids
  } catch {
    return null
  }
}

async function pullRequestHoldsCommits(
  git: LostWorkGit,
  gh: WorkerCleanupGh,
  cwd: string,
  base: string,
  signal?: AbortSignal
): Promise<boolean> {
  const branch = (
    await tryGit(git, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd, signal })
  )?.trim()
  if (!branch) {
    return false
  }
  const cherry = await tryGit(git, ['cherry', base, 'HEAD'], { cwd, signal })
  const missing = (cherry ?? '')
    .split('\n')
    .filter((line) => line.startsWith('+ '))
    .map((line) => line.slice(2).trim().toLowerCase())
  if (cherry === null || missing.length === 0) {
    return false
  }
  const merged = await mergedPullRequestCommits(gh, cwd, branch, signal)
  return merged !== null && missing.every((oid) => merged.has(oid))
}

export async function landedAnotherWay(
  git: LostWorkGit,
  gh: WorkerCleanupGh | null,
  cwd: string,
  bases: readonly string[],
  nearest: string,
  signal?: AbortSignal
): Promise<WorkerWorkspaceLanding['landedBy'] | null> {
  for (const base of bases) {
    if (await filesEqualBase(git, cwd, base, signal)) {
      return 'files'
    }
  }
  for (const base of bases) {
    const squashed = await isSquashMerged(
      git,
      cwd,
      base,
      'HEAD',
      () => readBasePatchIds(git, cwd, base, SQUASH_LOOKBACK, signal),
      signal
    )
    if (squashed === true) {
      return 'squash'
    }
  }
  if (gh && (await pullRequestHoldsCommits(git, gh, cwd, nearest, signal))) {
    return 'pull-request'
  }
  return null
}
