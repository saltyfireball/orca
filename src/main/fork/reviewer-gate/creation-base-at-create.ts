// Reviewer gate (BAD-1589, FORK.md): the review base Orca records when it creates a workspace. A new
// branch keeps the commit it was made from (BAD-1547); a checkout of a branch that already existed
// gets the merge base of that branch with the project's base ref, read in the project's own
// checkout before any agent runs in the new one.
import {
  forkCreationBaseMeta,
  resolveProjectCreationBase,
  type ForkCreationBase
} from '../../../shared/fork/review-creation-base'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'

export async function forkCreationBaseAtCreate(input: {
  head: string | undefined
  ref: string | undefined
  existingBranch: boolean
  repo: { path: string; worktreeBaseRef?: string | null }
  gitOptions: LocalGitExecOptions
}): Promise<{ forkCreationBase?: ForkCreationBase }> {
  if (!input.existingBranch) {
    return forkCreationBaseMeta(input)
  }
  const git = async (args: string[]): Promise<string> => {
    try {
      return (
        await gitExecFileAsync(args, { cwd: input.repo.path, ...input.gitOptions })
      ).stdout.trim()
    } catch {
      return ''
    }
  }
  // A base that cannot be read now is filled at the first review, from the same checkout.
  const base = await resolveProjectCreationBase(git, {
    head: input.head?.trim() ?? '',
    repoBaseRef: input.repo.worktreeBaseRef
  }).catch(() => null)
  return base ? { forkCreationBase: base } : {}
}
