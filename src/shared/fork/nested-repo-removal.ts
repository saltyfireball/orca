// BAD-2120 (FORK.md "A workspace delete stops at a separate repository inside it"): the refusal's
// words, shared by the host that refuses and the clients that offer a person Force Delete for it.
export const NESTED_REPO_REMOVAL_PREFIX = 'Separate Git repositories inside this workspace'

const LISTED = 5

export type NestedRepoWork = { path: string; work: string[] }

export function nestedRepoRemovalMessage(found: readonly NestedRepoWork[]): string {
  const rows = found.slice(0, LISTED).map(({ path, work }) => `${path} (${work.join(', ')})`)
  const more = found.length > LISTED ? `, and ${found.length - LISTED} more` : ''
  return `${NESTED_REPO_REMOVAL_PREFIX} hold work a delete would lose: ${rows.join(', ')}${more}. ${NOTHING_DELETED}`
}

export function nestedRepoUncheckedMessage(reason: string): string {
  return `${NESTED_REPO_REMOVAL_PREFIX} could not be checked (${reason}). ${NOTHING_DELETED}`
}

const NOTHING_DELETED =
  'The workspace snapshot does not keep their files, so nothing was deleted. Push that work or move it out, then delete again. A person can delete it anyway with Force Delete in the Orca window; --force does not.'

export function isNestedRepoRemovalRefusal(message: string): boolean {
  return message.includes(NESTED_REPO_REMOVAL_PREFIX)
}
