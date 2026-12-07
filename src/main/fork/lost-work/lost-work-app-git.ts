// The app's git runner for the fork's read-only git questions (lost work, worker cleanup and
// archive, command guards, branch clashes). It passes stdin on: `hash-object --stdin-paths` reads
// its paths there (BAD-1165: without it every leftover file read as dirty). Each feature names
// itself in the trace's git.caller (BAD-1207: these sweeps were most of the unattributed spans).
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitRunnerWithCause } from '../../git/repository-git-cause'
import type { GitOperationCause } from '../../observability/git-operation-cause'
import type { LostWorkGit } from './lost-work-git'

export type ForkGitFeature = Extract<
  GitOperationCause['reason'],
  'branch-clashes' | 'worker-archive' | 'worker-cleanup' | 'lost-work' | 'command-guard'
>

const FEATURE_FAMILY: Record<ForkGitFeature, GitOperationCause['family']> = {
  'branch-clashes': 'refs',
  'worker-archive': 'cleanup',
  'worker-cleanup': 'cleanup',
  'lost-work': 'refs',
  'command-guard': 'cleanup'
}

// Lost work's push and restore are a person's; the sweeps' fetches nobody asked for (BAD-1477).
const runGit =
  (unattendedNetwork: boolean): LostWorkGit =>
  async (args, options) =>
    (
      await gitExecFileAsync(args, {
        cwd: options.cwd,
        signal: options.signal,
        stdin: options.stdin,
        ...(unattendedNetwork ? { unattendedNetwork: true as const } : {})
      })
    ).stdout

export function appLostWorkGit(feature: ForkGitFeature): LostWorkGit {
  return gitRunnerWithCause(
    { family: FEATURE_FAMILY[feature], reason: feature, cache: 'uncached' },
    runGit(feature !== 'lost-work')
  )
}
