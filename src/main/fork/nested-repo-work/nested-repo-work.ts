// BAD-2120 (FORK.md "A workspace delete stops at a separate repository inside it"): `git add -A`
// records a repository inside the workspace as one link, so the snapshot before a delete (BAD-677)
// holds none of its files. A delete refuses while such a repository holds work found nowhere else.
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import {
  nestedRepoRemovalMessage,
  nestedRepoUncheckedMessage,
  pausedOperationRemovalMessage,
  type NestedRepoWork
} from '../../../shared/fork/nested-repo-removal'
import { pausedOperationWords, type PausedOperation } from '#shared/fork/paused-operation'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '../../../shared/git/metadata/git-metadata-path'
import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readCheckoutIndex } from '../../git/worktrees/removal/worktree-submodule-repositories'
import { gitRunnerWithCause } from '../../git/repository-git-cause'
import { readPausedOperation } from '../paused-operation/read-paused-operation'
import { readWorktreeMoveNestedRepo } from '../worktree-move/worktree-move-carry'
import { findNestedCheckouts } from './nested-repo-scan'
import { forkNestedRepoWaiver } from './nested-repo-waiver'

const CHECK_TIMEOUT_MS = 60_000
const REPO_CONCURRENCY = 4

/** Extends upstream's refusal class, which every removal path rethrows without its recovery delete. */
export class ForkNestedRepoRefusal extends CheckoutIdentityRefusal {}

type Git = (args: string[], cwd: string) => Promise<string | null>

function quietGit(wslDistro: string | undefined, signal: AbortSignal): Git {
  const run = gitRunnerWithCause(
    { family: 'status', reason: 'nested-repo-work', cache: 'uncached' },
    async (args: string[], options: { cwd: string }) =>
      (
        await gitExecFileAsync(args, {
          cwd: options.cwd,
          signal,
          ...(wslDistro ? { wslDistro } : {})
        })
      ).stdout
  )
  // The repository's own config must start no monitor and hide no untracked file.
  const config = ['-c', 'core.fsmonitor=false', '-c', 'status.showUntrackedFiles=normal']
  return (args, cwd) =>
    run([...config, ...args], { cwd }).catch(() => {
      signal.throwIfAborted()
      return null
    })
}

/** The commit a clone started at: its remote had it, also when only a tag or shallow history did. */
async function clonedCommit(git: Git, dir: string): Promise<string[]> {
  const log = await git(['log', '-g', '--format=%H %gs', 'HEAD', '--'], dir)
  const first = log?.trim().split('\n').at(-1) ?? ''
  return / clone: from /.test(first) ? [first.slice(0, first.indexOf(' '))] : []
}

const NAMED_COMMITS = 3

/** `label` when `revs` selects a commit, with the newest ones named on request; null when unreadable. */
async function commitsOnlyHere(
  git: Git,
  dir: string,
  revs: string[],
  label: string,
  nameCommits: boolean
): Promise<string[] | null> {
  const output = ['-n', String(nameCommits ? NAMED_COMMITS + 1 : 1)]
  const format = nameCommits ? ['--format=%h %s'] : []
  const listed = await git(['rev-list', ...output, ...format, ...revs], dir)
  if (listed === null || !listed.trim()) {
    return listed === null ? null : []
  }
  if (!nameCommits) {
    return [label]
  }
  // rev-list prints a `commit <id>` line before each formatted one.
  const names = listed
    .split('\n')
    .filter((_, index) => index % 2 === 1)
    .map((line) => line.replace(/\p{C}/gu, ' ').trim().slice(0, 80))
  const more = names.length > NAMED_COMMITS ? '; and more' : ''
  return [`${label}: ${names.slice(0, NAMED_COMMITS).join('; ')}${more}`]
}

/** A status shows neither a paused operation nor what its autostash holds (BAD-2144). */
async function readPausedWork(dir: string, wslDistro: string | undefined): Promise<string[]> {
  const paused = await readPausedOperation(dir, { wslDistro }).catch(() => undefined)
  return paused === undefined ? ['unreadable'] : paused ? [pausedOperationWords(paused)] : []
}

async function readNestedWork(
  git: Git,
  root: string,
  path: string,
  wslDistro: string | undefined,
  nameCommits: boolean
): Promise<string[]> {
  const dir = join(root, path)
  const [gitDir, commonDir, prefix] =
    (await git(['rev-parse', '--git-dir', '--git-common-dir', '--show-prefix'], dir))?.split(
      '\n'
    ) ?? []
  if (!gitDir || !commonDir || prefix) {
    // Git read past this `.git` to the workspace's own, or could not read it. Empty, it is no repository.
    const entries = await readdir(join(dir, '.git')).catch(() => null)
    return entries?.length === 0 ? [] : ['unreadable']
  }
  const repo = await readWorktreeMoveNestedRepo(
    { git, exists: async () => true },
    root,
    path,
    'nested'
  )
  const work = (repo?.work ?? []).filter((entry) => entry !== 'commits on no remote')
  if (work.includes('unreadable')) {
    return work
  }
  work.push(...(await readPausedWork(dir, wslDistro)))
  const common = resolveGitMetadataPath(dir, commonDir, { wslDistro })
  const commonPath = common && (await realpath(common).catch(() => null))
  // A linked worktree of a repository elsewhere leaves its commits there; a loose HEAD may be pruned.
  if (gitDir !== commonDir && commonPath && !isPathInsideOrEqual(root, commonPath)) {
    const loose = await commitsOnlyHere(
      git,
      dir,
      ['HEAD', '--not', '--branches', '--tags', '--remotes'],
      'commits on no branch',
      nameCommits
    )
    return [...work, ...(loose ?? [])]
  }
  // The move reads HEAD only; a delete also loses the other branches and the stash.
  const unpushed = await commitsOnlyHere(
    git,
    dir,
    ['--exclude=refs/tags/*', '--all', '--not', '--remotes', ...(await clonedCommit(git, dir))],
    'commits or a stash on no remote',
    nameCommits
  )
  return [...work, ...(unpushed ?? ['unreadable'])]
}

/** Each checkout below `worktreePath` holding work a delete would lose. Throws when it cannot tell. */
export async function readNestedRepoWork(
  worktreePath: string,
  options: {
    wslDistro?: string
    signal: AbortSignal
    skipSubmodules?: boolean
    approvedWorktrees?: readonly string[]
    /** BAD-2248: only this folder of the workspace, as Git prints its path. */
    within?: string
    nameCommits?: boolean
  }
): Promise<NestedRepoWork[]> {
  const host = resolveWorktreeHostPath(worktreePath, options) ?? worktreePath
  const root = await realpath(host)
  const found = await findNestedCheckouts(root, options.signal, options.within)
  if (found.length === 0) {
    return []
  }
  const git = quietGit(options.wslDistro, options.signal)
  const skipped = new Set(
    options.skipSubmodules
      ? (
          await readCheckoutIndex({
            cwd: host,
            signal: options.signal,
            ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
          })
        ).gitlinks
      : []
  )
  // Upstream's Force Delete words give up a submodule's files, not an operation nobody can see.
  for (const path of options.approvedWorktrees ?? []) {
    const real = await realpath(resolveWorktreeHostPath(path, options) ?? path).catch(() => null)
    if (real) {
      skipped.add(relative(root, real).replaceAll('\\', '/'))
    }
  }
  const repos = await mapWithConcurrency(found, REPO_CONCURRENCY, async (path) => ({
    path,
    work: skipped.has(path)
      ? await readPausedWork(join(root, path), options.wslDistro)
      : await readNestedWork(git, root, path, options.wslDistro, options.nameCommits === true)
  }))
  return repos.filter(({ work }) => work.length > 0)
}

/** Refuses a delete of `worktreePath` over a repository inside it, or an operation paused in it,
 *  unless a person waived it. */
export async function forkRefuseNestedRepoWork(
  worktreePath: string,
  options: {
    wslDistro?: string
    signal?: AbortSignal
    /** Nested worktrees the caller agreed to delete too (BAD-2188): only a paused operation counts. */
    approvedWorktrees?: readonly string[]
  } = {},
  name?: string
): Promise<void> {
  const waiver = forkNestedRepoWaiver()
  if (waiver.nested) {
    return
  }
  const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS)
  let found: NestedRepoWork[]
  let paused: PausedOperation | null
  try {
    await lstat(resolveWorktreeHostPath(worktreePath, options) ?? worktreePath)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    paused = await readPausedOperation(worktreePath, { wslDistro: options.wslDistro, signal })
    found = await readNestedRepoWork(worktreePath, {
      wslDistro: options.wslDistro,
      signal,
      skipSubmodules: waiver.submodules,
      approvedWorktrees: options.approvedWorktrees
    })
  } catch (error) {
    options.signal?.throwIfAborted()
    // Nothing on disk: the paths for a missing checkout decide.
    if (isDefinitiveAbsence(error)) {
      return
    }
    const reason = timeout.aborted
      ? `it took over ${CHECK_TIMEOUT_MS / 1000} seconds`
      : error instanceof Error
        ? error.message
        : String(error)
    throw new ForkNestedRepoRefusal(nestedRepoUncheckedMessage(reason), { cause: error })
  }
  // A companion's own operation is one more named checkout; the workspace's own leads the message.
  const named = name ? found.map((repo) => ({ ...repo, path: `${name}: ${repo.path}` })) : found
  if (paused && !name) {
    throw new ForkNestedRepoRefusal(pausedOperationRemovalMessage(paused, named))
  }
  const all =
    paused && name ? [{ path: name, work: [pausedOperationWords(paused)] }, ...named] : named
  if (all.length > 0) {
    throw new ForkNestedRepoRefusal(nestedRepoRemovalMessage(all))
  }
}
