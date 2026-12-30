// Worker archive (FORK.md, BAD-669): what a finished worker's checkout still holds. Landed means
// every commit on its branch is on a base branch, by ancestry or by patch (`git cherry`), since
// work lands by cherry-pick or fast-forward and resyncs rewrite shas. Every failure reads as
// null, which the decision treats as "unknown": the workspace stays.
import type { WorkerWorkspaceLanding } from '../../../shared/fork/worker-archive'
import type { WorkerCleanupGh } from '../worker-cleanup/worker-cleanup-git'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { landedAnotherWay } from './worker-archive-squash'
import { readWorkerLeftovers } from './worker-archive-leftovers'
import {
  countDirtyFiles,
  countUnmergedCommits,
  resolveLostWorkBase,
  tryGit,
  type LostWorkGit
} from '../lost-work/lost-work-git'

const SAFE_REF = /^[A-Za-z0-9._/-]+$/

async function remoteDefaultRefs(git: LostWorkGit, cwd: string, signal?: AbortSignal) {
  const remotes = ((await tryGit(git, ['remote'], { cwd, signal })) ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const refs: string[] = []
  for (const remote of remotes) {
    const target = (
      (await tryGit(git, ['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`], {
        cwd,
        signal
      })) ?? ''
    ).trim()
    const prefix = 'refs/remotes/'
    if (target.startsWith(prefix)) {
      refs.push(target.slice(prefix.length))
    }
  }
  return refs
}

async function refExists(git: LostWorkGit, cwd: string, ref: string, signal?: AbortSignal) {
  if (!SAFE_REF.test(ref) || ref.startsWith('-')) {
    return false
  }
  const out = await tryGit(git, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd,
    signal
  })
  return (out?.trim().length ?? 0) > 0
}

/**
 * The branches work may have landed on: each remote's default branch, the project's default, and
 * the branch the workspace was created from. Several remotes are normal (a fork next to its
 * upstream), so a commit counts as landed when any of them has it.
 */
export async function workerArchiveBases(
  git: LostWorkGit,
  cwd: string,
  baseRef: string | undefined,
  signal?: AbortSignal
): Promise<string[]> {
  const found = new Set<string>(await remoteDefaultRefs(git, cwd, signal))
  const base = await resolveLostWorkBase(git, cwd, undefined, signal)
  if (base) {
    found.add(base.ref)
  }
  if (baseRef) {
    found.add(baseRef)
  }
  const bases: string[] = []
  for (const ref of found) {
    if (await refExists(git, cwd, ref, signal)) {
      bases.push(ref)
    }
  }
  return bases
}

/** The bases by how many commits HEAD has that each lacks, fewest first; unreadable ones last. */
async function nearestFirst(
  git: LostWorkGit,
  cwd: string,
  bases: readonly string[],
  signal?: AbortSignal
): Promise<string[]> {
  const ahead = await Promise.all(
    bases.map(async (base) => {
      const out = await tryGit(git, ['rev-list', '--count', `${base}..HEAD`], { cwd, signal })
      const count = Number.parseInt(out?.trim() ?? '', 10)
      return { base, count: Number.isFinite(count) ? count : Number.MAX_SAFE_INTEGER }
    })
  )
  return ahead.sort((a, b) => a.count - b.count).map(({ base }) => base)
}

/**
 * Commits on HEAD that no base has, by patch: the fewest over the bases; null when unreadable.
 * Stops at a base that has them all: `git cherry` against a diverged upstream takes seconds, more
 * than the command guard waits for this answer (BAD-2235).
 */
async function countUnlanded(
  git: LostWorkGit,
  cwd: string,
  bases: readonly string[],
  signal?: AbortSignal
): Promise<{ count: number; base: string } | null> {
  let best: { count: number; base: string } | null = null
  for (const base of await nearestFirst(git, cwd, bases, signal)) {
    const count = await countUnmergedCommits(git, cwd, base, 'HEAD', signal)
    if (count !== null && (best === null || count < best.count)) {
      best = { count, base }
    }
    if (count === 0) {
      break
    }
  }
  return best
}

/**
 * Uncommitted and untracked files (ignored build output does not count) and the commits on HEAD
 * that no base has. A branch with no commits of its own has none, so it reads as landed. Changes
 * already on a base are leftovers, not dirty (BAD-1031), and a branch whose work reached a base by
 * a squash merge, or whose merged pull request holds its commits, reads as landed (`landedBy`).
 */
export async function readWorkerArchiveLanding(
  git: LostWorkGit,
  cwd: string,
  baseRef: string | undefined,
  signal?: AbortSignal,
  options: { gh?: WorkerCleanupGh | null; nested?: boolean } = {}
): Promise<WorkerWorkspaceLanding> {
  const bases = await workerArchiveBases(git, cwd, baseRef, signal)
  const nestedLanded = async (path: string): Promise<boolean> => {
    if (options.nested === false) {
      return false
    }
    const inner = await readWorkerArchiveLanding(git, path, undefined, signal, {
      gh: options.gh,
      nested: false
    })
    return inner.dirtyFiles === 0 && !inner.leftoverFiles && inner.unlandedCommits === 0
  }
  const leftovers = await readWorkerLeftovers(git, cwd, bases, nestedLanded, signal)
  const dirtyFiles = leftovers ? leftovers.dirty : await countDirtyFiles(git, cwd, signal)
  const extra: Pick<WorkerWorkspaceLanding, 'leftoverFiles' | 'nestedWorktrees'> = {
    ...(leftovers?.leftover ? { leftoverFiles: leftovers.leftover } : {}),
    ...(leftovers?.nestedWorktrees.length ? { nestedWorktrees: leftovers.nestedWorktrees } : {})
  }
  if (bases.length === 0) {
    return { dirtyFiles, unlandedCommits: null, ...extra }
  }
  const unlanded = await countUnlanded(git, cwd, bases, signal)
  if (!unlanded || unlanded.count === 0) {
    return { dirtyFiles, unlandedCommits: unlanded?.count ?? null, ...extra }
  }
  const landedBy = await landedAnotherWay(
    git,
    options.gh ?? null,
    cwd,
    bases,
    unlanded.base,
    signal
  )
  return landedBy
    ? { dirtyFiles, unlandedCommits: 0, landedBy, ...extra }
    : { dirtyFiles, unlandedCommits: unlanded.count, ...extra }
}

/**
 * BAD-1031: fetch each remote's default branch, so work merged since the last fetch reads as
 * landed. True when at least one fetch went through. Only remote-tracking refs move.
 */
export async function fetchWorkerArchiveBases(
  git: LostWorkGit,
  cwd: string,
  signal?: AbortSignal
): Promise<boolean> {
  let fetched = false
  for (const ref of await remoteDefaultRefs(git, cwd, signal)) {
    const slash = ref.indexOf('/')
    const remote = ref.slice(0, slash)
    const branch = ref.slice(slash + 1)
    if (slash <= 0 || !SAFE_REF.test(ref) || remote.startsWith('-') || branch.startsWith('-')) {
      continue
    }
    const out = await tryGit(
      git,
      [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        // BAD-1684: a submodule's own config (which nothing here reads) never starts a fetch program.
        '--no-recurse-submodules',
        remote,
        `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`
      ],
      { cwd, signal }
    ).catch(() => null)
    fetched = fetched || out !== null
  }
  return fetched
}

/** One fetch of a project's bases per manual cleanup is bounded by this. */
const FETCH_TIMEOUT_MS = 30_000

/** BAD-1031: a blocked workspace's project fetches its bases once per cleanup, then is read again. */
export function refreshBasesOncePerProject(
  git: LostWorkGit
): (worktree: { id: string; path: string }) => Promise<boolean> {
  const fetched = new Map<string, Promise<boolean>>()
  return (worktree) => {
    const project = splitWorktreeId(worktree.id)?.repoId ?? worktree.path
    let done = fetched.get(project)
    if (!done) {
      done = fetchWorkerArchiveBases(git, worktree.path, AbortSignal.timeout(FETCH_TIMEOUT_MS))
      fetched.set(project, done)
      return done
    }
    // A later workspace of a fetched project has nothing new to read.
    return Promise.resolve(false)
  }
}
