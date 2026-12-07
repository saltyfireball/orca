// BAD-1550 (FORK.md "Worktree move"): what a move carries from the source: the staged diff, the
// carried lists, and the submodules and nested repositories of a workspace, which
// a move's patch carries as one link each, never their files, and what each holds.
import { join } from 'node:path'
import { worktreeMoveStatusLists } from '../../../shared/fork/worktree-move/worktree-move-carried'
import type {
  WorktreeMoveCarried,
  WorktreeMoveNestedRepo
} from '../../../shared/fork/worktree-move/worktree-move-wire'

type NestedDeps = {
  exists(path: string): Promise<boolean>
  /** Runs git in `cwd`; null when it fails. */
  git(args: string[], cwd: string): Promise<string | null>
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
    const dir = join(cwd, path)
    // A submodule that was never initialised has no files to leave behind.
    if (!(await deps.exists(join(dir, '.git')))) {
      continue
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
    repos.push({ path, kind, work })
  }
  return repos
}

type CarryDeps = {
  git(args: string[], options: { cwd: string }): Promise<string>
  gitBuffer(args: string[], options: { cwd: string }): Promise<Buffer>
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
    ? await deps.gitBuffer(['diff', '--binary', '--cached', 'HEAD'], { cwd })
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
