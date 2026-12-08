// Reviewer gate (BAD-1547, FORK.md): the commit Orca created a workspace's branch from, kept in
// Orca's own workspace record. The review takes its merge base from it, not from anything in the
// checkout, which the agent under review can write (git config, the reflog, its refs).
import { reviewBaseCandidates } from './reviewer-gate-base'

/** What Orca recorded when it created the branch: the base it named and the commit it was. */
export type ForkCreationBase = { ref: string; sha: string }

const SHA_PATTERN = /^[0-9a-f]{40,64}$/u

/**
 * The record for a workspace Orca just created, as the field to merge into its WorktreeMeta. A
 * checkout of a branch that already existed was not made from a base here, so it gets none from
 * this (BAD-1589: `forkCreationBaseAtCreate` resolves one for it); nor does a listing without a
 * full commit id.
 */
export function forkCreationBaseMeta(input: {
  head: string | undefined
  ref: string | undefined
  existingBranch: boolean
}): { forkCreationBase?: ForkCreationBase } {
  const ref = input.ref?.trim() ?? ''
  const sha = input.head?.trim() ?? ''
  if (input.existingBranch || !ref || !SHA_PATTERN.test(sha)) {
    return {}
  }
  return { forkCreationBase: { ref, sha } }
}

/** A stored record, checked again on read: the file is on disk and may have been edited. */
export function readForkCreationBase(raw: unknown): ForkCreationBase | null {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const { ref, sha } = raw as { ref?: unknown; sha?: unknown }
  return typeof ref === 'string' && ref.trim() && typeof sha === 'string' && SHA_PATTERN.test(sha)
    ? { ref: ref.trim(), sha }
    : null
}

/** One git read in the project's own checkout: its trimmed output, or '' when it fails. */
export type ProjectGitRead = (args: string[]) => Promise<string>

/**
 * BAD-1589: the base of a workspace Orca did not create a branch for (a checkout of a branch that
 * already existed, a workspace from before the record): the merge base of its head with the
 * project's base ref setting, else with the default remote's HEAD, read in the project's primary
 * checkout or bare repository, never in the workspace under review. Null when none resolves.
 */
export async function resolveProjectCreationBase(
  git: ProjectGitRead,
  input: { head: string; repoBaseRef?: string | null }
): Promise<ForkCreationBase | null> {
  if (!SHA_PATTERN.test(input.head)) {
    return null
  }
  const remoteHead = await git(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])
  for (const ref of reviewBaseCandidates({ repoBaseRef: input.repoBaseRef, remoteHead })) {
    const sha = (await git(['merge-base', input.head, ref])).trim()
    if (SHA_PATTERN.test(sha)) {
      return { ref, sha }
    }
  }
  return null
}
