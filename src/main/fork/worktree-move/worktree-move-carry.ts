// BAD-1550 (FORK.md "Worktree move"): what a move carries from the source: the staged diff, the
// carried lists, and the submodules and nested repositories of a workspace, which
// a move's patch carries as one link each, never their files, and what each holds.
import { join, resolve } from 'node:path'
import { CHECKPOINT_INDEX_CONFIG } from '../../native-chat/checkpoints/git/git-checkpoint-env'
import { NO_DIFF_PROGRAM_ARGS } from '../../../shared/fork/git-checkout-filters'
import { worktreeMoveStatusLists } from '../../../shared/fork/worktree-move/worktree-move-carried'
import {
  WORKTREE_MOVE_LISTED_UNMERGED,
  worktreeMoveInProgressMessage,
  type WorktreeMoveInProgress,
  type WorktreeMoveOperation
} from '../../../shared/fork/worktree-move/worktree-move-in-progress'
import { worktreeMoveNestedWorkMessage } from '../../../shared/fork/worktree-move/worktree-move-plan'
import type {
  WorktreeMoveCarried,
  WorktreeMoveNestedRepo
} from '../../../shared/fork/worktree-move/worktree-move-wire'

type NestedDeps = {
  exists(path: string): Promise<boolean>
  /** Runs git in `cwd`; null when it fails. */
  git(args: string[], cwd: string): Promise<string | null>
  /** BAD-1631: reads a file in the git directory (the sequencer's todo); null when unreadable. */
  read?(path: string): Promise<string | null>
}

/** The tree reads over a host's file system and its git (null when git fails). */
export function worktreeMoveTreeDeps(
  fs: { exists(path: string): Promise<boolean>; read(path: string): Promise<Buffer> },
  git: NestedDeps['git']
): NestedDeps {
  return {
    exists: (path) => fs.exists(path),
    git,
    read: async (path) => (await fs.read(path).catch(() => null))?.toString() ?? null
  }
}

/** One repository inside the tree and what it holds; null without files of its own. */
export async function readWorktreeMoveNestedRepo(
  deps: NestedDeps,
  cwd: string,
  path: string,
  kind: WorktreeMoveNestedRepo['kind']
): Promise<WorktreeMoveNestedRepo | null> {
  const dir = join(cwd, path)
  // A submodule that was never initialised has no files to leave behind.
  if (!(await deps.exists(join(dir, '.git')))) {
    return null
  }
  const work: string[] = []
  const status = await deps.git(['status', '--porcelain'], dir)
  if (status === null) {
    work.push('unreadable')
  } else if (status.trim()) {
    work.push('uncommitted changes')
  }
  if ((await deps.git(['rev-list', '-n', '1', 'HEAD', '--not', '--remotes'], dir))?.trim()) {
    work.push('commits on no remote')
  }
  return { path, kind, work }
}

/** Submodules (gitlinks in the index) and repositories nested untracked in the tree. */
export async function readWorktreeMoveNestedRepos(
  deps: NestedDeps,
  cwd: string,
  untrackedAll: readonly string[]
): Promise<WorktreeMoveNestedRepo[]> {
  const stage = (await deps.git(['ls-files', '--stage', '-z'], cwd)) ?? ''
  const found: { path: string; kind: WorktreeMoveNestedRepo['kind'] }[] = [
    ...stage
      .split('\0')
      .filter((entry) => entry.startsWith('160000 '))
      .map((entry) => ({ path: entry.slice(entry.indexOf('\t') + 1), kind: 'submodule' as const })),
    ...untrackedAll
      .filter((path) => path.endsWith('/'))
      .map((path) => ({ path: path.slice(0, -1), kind: 'nested' as const }))
  ]
  const repos: WorktreeMoveNestedRepo[] = []
  for (const { path, kind } of found) {
    const repo = await readWorktreeMoveNestedRepo(deps, cwd, path, kind)
    if (repo) {
      repos.push(repo)
    }
  }
  return repos
}

type CarryDeps = {
  git(args: string[], options: { cwd: string }): Promise<string>
  gitBuffer(args: string[], options: { cwd: string }): Promise<Buffer>
}

type PatchDeps = {
  git(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<string>
  gitBuffer(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<Buffer>
  fs: {
    tempDir(): Promise<string>
    exists(path: string): Promise<boolean>
    copy(from: string, to: string): Promise<void>
    remove(path: string): Promise<void>
  }
}

/**
 * A diff of everything uncommitted, built in a scratch index so the user's index is untouched.
 * Its git add starts no fsmonitor (BAD-1586); the service's git starts no filter the checkout's
 * own config names, and the diff no external diff or textconv program (BAD-1628).
 */
export async function buildWorktreeMovePatch(deps: PatchDeps, cwd: string): Promise<Buffer> {
  const dir = await deps.fs.tempDir()
  try {
    const indexPath = resolve(
      cwd,
      (await deps.git(['rev-parse', '--git-path', 'index'], { cwd })).trim()
    )
    const scratch = join(dir, 'index')
    if (await deps.fs.exists(indexPath)) {
      await deps.fs.copy(indexPath, scratch)
    }
    const env = { ...process.env, GIT_INDEX_FILE: scratch }
    await deps.git([...CHECKPOINT_INDEX_CONFIG, 'add', '-A'], { cwd, env })
    return await deps.gitBuffer(['diff', ...NO_DIFF_PROGRAM_ARGS, '--binary', '--cached', 'HEAD'], {
      cwd,
      env
    })
  } finally {
    await deps.fs.remove(dir)
  }
}

/**
 * The real index's own diff, so what was staged is staged on the target too, and what the move
 * carries: commits on no remote, and the uncommitted files only when the patch travels.
 */
export async function readWorktreeMoveCarry(
  deps: CarryDeps,
  cwd: string,
  patch: boolean
): Promise<{ staged: Buffer | null; carried: WorktreeMoveCarried }> {
  const optional = (args: string[]) => deps.git(args, { cwd }).catch(() => null)
  const staged = patch
    ? await deps.gitBuffer(['diff', ...NO_DIFF_PROGRAM_ARGS, '--binary', '--cached', 'HEAD'], {
        cwd
      })
    : null
  const status = patch
    ? await optional(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    : null
  const commits = await optional(['rev-list', '--count', 'HEAD', '--not', '--remotes'])
  return {
    staged,
    carried: { commits: Number(commits?.trim() || 0), ...worktreeMoveStatusLists(status ?? '') }
  }
}

// rebase-apply holds a rebase or, with `applying`, a git am. `sequencer` alone (BAD-1631) is a
// cherry-pick or revert of several commits stopped between two of them: the stopped step was
// committed by hand, so no CHERRY_PICK_HEAD, REVERT_HEAD or unmerged path is left, only the rest.
const OPERATION_MARKERS: [string, WorktreeMoveOperation][] = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply/applying', 'am'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
  ['sequencer', 'cherry-pick']
]

/** A sequence's todo names its kind on each line (`pick` or `revert`); a pick when unreadable. */
async function sequencerOperation(
  deps: NestedDeps,
  gitDir: string
): Promise<WorktreeMoveOperation> {
  const todo = (await deps.read?.(join(gitDir, 'sequencer', 'todo'))) ?? ''
  return /^\s*revert\b/u.test(todo) ? 'revert' : 'cherry-pick'
}

/** BAD-1593: the operation in progress in the checkout's own git directory, and unmerged paths. */
export async function readWorktreeMoveInProgress(
  deps: NestedDeps,
  cwd: string
): Promise<WorktreeMoveInProgress | null> {
  const gitDir = (await deps.git(['rev-parse', '--absolute-git-dir'], cwd))?.trim()
  let operation: WorktreeMoveOperation | null = null
  for (const [marker, name] of gitDir ? OPERATION_MARKERS : []) {
    if (await deps.exists(join(gitDir as string, marker))) {
      operation = marker === 'sequencer' ? await sequencerOperation(deps, gitDir as string) : name
      break
    }
  }
  const stage = (await deps.git(['ls-files', '--unmerged', '-z'], cwd)) ?? ''
  const unmerged = [
    ...new Set(
      stage
        .split('\0')
        .filter(Boolean)
        .map((entry) => entry.slice(entry.indexOf('\t') + 1))
    )
  ]
  if (!operation && unmerged.length === 0) {
    return null
  }
  return {
    operation,
    unmerged: unmerged.slice(0, WORKTREE_MOVE_LISTED_UNMERGED),
    unmergedCount: unmerged.length
  }
}

/** What the inspect reply says about the tree beyond its status: nested repositories and operations. */
export async function readWorktreeMoveTreeFacts(
  deps: NestedDeps,
  cwd: string,
  untrackedAll: readonly string[]
): Promise<{ nestedRepos: WorktreeMoveNestedRepo[]; inProgress: WorktreeMoveInProgress | null }> {
  return {
    nestedRepos: await readWorktreeMoveNestedRepos(deps, cwd, untrackedAll),
    inProgress: await readWorktreeMoveInProgress(deps, cwd)
  }
}

/**
 * BAD-1631: the source's own refusal in the export, so an older mover or a hand-made call gets the
 * planner's answer: a checkout mid-operation is never carried as plain edits.
 */
export async function refuseWorktreeMoveInProgress(deps: NestedDeps, cwd: string): Promise<void> {
  const inProgress = await readWorktreeMoveInProgress(deps, cwd)
  if (inProgress) {
    throw new Error(worktreeMoveInProgressMessage(inProgress))
  }
}

/**
 * BAD-1688: the planner's nested-work refusal, in the export itself, so a hand-made or older caller
 * never carries a workspace whose submodule or nested repository (a linked worktree inside it too)
 * holds work the move would leave behind on a source it then removes. Uncommitted changes there
 * count only when the patch travels; without it the mover leaves them on the source.
 */
export async function refuseWorktreeMoveNestedWork(
  deps: NestedDeps,
  cwd: string,
  patch: boolean
): Promise<void> {
  const untracked =
    (await deps.git(['ls-files', '--others', '--exclude-standard', '-z'], cwd)) ?? ''
  const nested = await readWorktreeMoveNestedRepos(deps, cwd, untracked.split('\0').filter(Boolean))
  const message = worktreeMoveNestedWorkMessage(nested, !patch)
  if (message) {
    throw new Error(message)
  }
}
