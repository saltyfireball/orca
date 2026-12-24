// CI fix loop limit (BAD-2052): this host's reads behind the guard in ci-fix-loop-guard.ts.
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

/** Whether one of these worktrees made the commit: it is in its HEAD history as made there. Null when
 *  none did but one could not be read (BAD-2098). */
export async function commitMadeInWorktrees(
  paths: readonly string[],
  sha: string
): Promise<boolean | null> {
  let unread = false
  for (const path of paths) {
    const log = await gitExecFileAsync(
      ['log', '-g', '-n', String(REFLOG_ENTRIES_READ), '--format=%H%x1f%gs', 'HEAD'],
      { cwd: path }
    )
      .then(({ stdout }) => String(stdout))
      .catch(() => null)
    if (log === null) {
      unread = true
      continue
    }
    for (const line of log.split('\n')) {
      const [hash, subject] = line.split('\x1f')
      if (hash === sha && subject !== undefined && MADE_HERE.some((made) => made.test(subject))) {
        return true
      }
    }
  }
  return unread ? null : false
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
