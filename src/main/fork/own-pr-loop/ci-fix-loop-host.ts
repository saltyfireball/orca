// CI fix loop limit (BAD-2052): this host's reads behind the guard in ci-fix-loop-guard.ts.
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import type { CiBranchFailure } from './ci-fix-loop-guard'

// How far back a worktree's HEAD history is read for the commit.
const REFLOG_ENTRIES_READ = 300
// HEAD reflog entries that made a commit there: commit (and amend, merge, initial), a rebase's picks
// and finish, cherry-pick and revert. A pull, merge, reset or checkout of someone else's commit is not.
const MADE_HERE = /^(commit|rebase|cherry-pick|revert)\b/

/** Whether one of these worktrees made the commit: it is in its HEAD history as made there. */
export async function commitMadeInWorktrees(
  paths: readonly string[],
  sha: string
): Promise<boolean> {
  for (const path of paths) {
    const log = await gitExecFileAsync(
      ['log', '-g', '-n', String(REFLOG_ENTRIES_READ), '--format=%H%x1f%gs', 'HEAD'],
      { cwd: path }
    )
      .then(({ stdout }) => String(stdout))
      .catch(() => '')
    for (const line of log.split('\n')) {
      const [hash, subject] = line.split('\x1f')
      if (hash === sha && subject !== undefined && MADE_HERE.test(subject)) {
        return true
      }
    }
  }
  return false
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
