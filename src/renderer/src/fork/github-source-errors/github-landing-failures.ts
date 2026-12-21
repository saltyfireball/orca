// Fork (BAD-703, FORK.md): the Tasks GitHub landing refresh sets the failed count and the fork's
// per-source failures together. task-page-github-landing-refresh-run.tsx sits at max-lines, so each
// of its failure count writes comes through here as one call.
import type { GitHubFailedSource } from '../../../../shared/fork/github-source-deadline'

export function forkSetGitHubLandingFailures(
  model: {
    setFailedCount: (count: number) => void
    setFailedSources: (sources: GitHubFailedSource[]) => void
  },
  count: number,
  sources: readonly GitHubFailedSource[] = []
): void {
  model.setFailedCount(count)
  model.setFailedSources([...sources])
}
