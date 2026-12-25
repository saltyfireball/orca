// CI fix loop limit (BAD-2052): this host's reads behind the guard in ci-fix-loop-guard.ts.
import { resolve } from 'node:path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { CiBranchFailure } from './ci-fix-loop-guard'

// How far back a worktree's HEAD history is read for the commit.
const REFLOG_ENTRIES_READ = 300
// HEAD reflog entries git writes only for a commit it made there: commit (and amend, merge, initial),
// cherry-pick, revert, a step of a rebase or pull --rebase, and a merge or pull that made a merge commit.
// A move to a commit someone else made reads fast-forward, or a rebase's (start), (reset) or (finish).
const MADE_HERE = [
  /^commit\b/,
  /^(cherry-pick|revert): (?!fast-forward$)/,
  /^(rebase|pull)\b.*? \((pick|reword|edit|squash|fixup|merge|continue)\): /,
  /^(merge|pull)\b.*: Merge made by /
]

/** The commits this worktree made, newest first, from its HEAD history; null when it cannot be read. */
export async function commitsMadeIn(path: string): Promise<string[] | null> {
  const log = await gitExecFileAsync(
    ['log', '-g', '-n', String(REFLOG_ENTRIES_READ), '--format=%H%x1f%gs', 'HEAD'],
    { cwd: path }
  )
    .then(({ stdout }) => String(stdout))
    .catch(() => null)
  return (
    log?.split('\n').flatMap((line) => {
      const [hash, subject] = line.split('\x1f')
      return hash && subject !== undefined && MADE_HERE.some((made) => made.test(subject))
        ? [hash]
        : []
    }) ?? null
  )
}

/** Whether one of these worktrees made the commit, and the ones that could not be read (BAD-2098). */
export async function commitMadeInWorktrees(
  paths: Iterable<string>,
  sha: string
): Promise<{ made: boolean; unread: string[] }> {
  const unread: string[] = []
  for (const path of paths) {
    const commits = await commitsMadeIn(path)
    if (commits?.includes(sha)) {
      return { made: true, unread: [] }
    }
    if (!commits) {
      unread.push(path)
    }
  }
  return { made: false, unread }
}

/** BAD-2118: the git folder that keeps a worktree's commits once the worktree is gone. */
export async function gitFolderOf(path: string): Promise<string | null> {
  const dir = await gitExecFileAsync(['rev-parse', '--git-common-dir'], { cwd: path })
    .then(({ stdout }) => String(stdout).trim())
    .catch(() => '')
  return dir ? resolve(path, dir) : null
}

/** BAD-2118: whether this git folder can be read and does not hold the commit, so no worktree of it
 *  made it: git keeps a removed worktree's commits for days. */
export async function gitFolderLacks(gitFolder: string, sha: string): Promise<boolean> {
  if (!/^[0-9a-f]{40,64}$/u.test(sha)) {
    return false
  }
  return await gitExecFileAsync(['rev-list', '--no-walk', '--ignore-missing', sha], {
    cwd: gitFolder
  })
    .then(({ stdout }) => String(stdout).trim() === '')
    .catch(() => false)
}

/** When the workflow last passed on the branch, from GitHub (ms); 0 when never or unreadable. */
export async function ghLastCiPassAt(failure: CiBranchFailure): Promise<number> {
  const query = `branch=${encodeURIComponent(failure.headBranch)}&status=success&per_page=1`
  const { stdout } = await ghExecFileAsync(
    [
      'api',
      `repositories/${failure.repoId}/actions/workflows/${failure.workflowId}/runs?${query}`,
      '--jq',
      '.workflow_runs[0].created_at // ""'
    ],
    { idempotent: true }
  )
  const at = Date.parse(stdout.trim())
  return Number.isFinite(at) ? at : 0
}
