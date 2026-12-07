// Reviewer gate (BAD-1547, FORK.md): the commit Orca created a workspace's branch from, kept in
// Orca's own workspace record. The review takes its merge base from it, not from anything in the
// checkout, which the agent under review can write (git config, the reflog, its refs).

/** What Orca recorded when it created the branch: the base it named and the commit it was. */
export type ForkCreationBase = { ref: string; sha: string }

const SHA_PATTERN = /^[0-9a-f]{40,64}$/u

/**
 * The record for a workspace Orca just created, as the field to merge into its WorktreeMeta. A
 * checkout of a branch that already existed was not made from a base here, so it gets none; nor
 * does a listing without a full commit id.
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
