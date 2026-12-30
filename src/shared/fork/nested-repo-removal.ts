// BAD-2120 (FORK.md "A workspace delete stops at a separate repository inside it"): the refusal's
// words, shared by the host that refuses and the clients that offer a person Force Delete for it.
import { pausedOperationWords, type PausedOperation } from './paused-operation'
import { WORKTREE_MOVE_OPERATION_ENDS } from './worktree-move/worktree-move-in-progress'
import { UNPLUGGED_DRIVE_REMOVAL_PREFIX } from './missing-drive-words'

export const NESTED_REPO_REMOVAL_PREFIX = 'Separate Git repositories inside this workspace'
export const PAUSED_OPERATION_REMOVAL_PREFIX = 'Git work is unfinished in this workspace:'

const LISTED = 5

export type NestedRepoWork = { path: string; work: string[] }

export function nestedRepoRows(found: readonly NestedRepoWork[]): string {
  const rows = found.slice(0, LISTED).map(({ path, work }) => `${path} (${work.join(', ')})`)
  const more = found.length > LISTED ? `, and ${found.length - LISTED} more` : ''
  return `${rows.join(', ')}${more}`
}

export function nestedRepoRemovalMessage(found: readonly NestedRepoWork[]): string {
  return `${NESTED_REPO_REMOVAL_PREFIX} hold work a delete would lose: ${nestedRepoRows(found)}. ${NOTHING_DELETED}`
}

/** `nested` goes in the same message, so a person who forces past it has read all of it. */
export function pausedOperationRemovalMessage(
  paused: PausedOperation,
  nested: readonly NestedRepoWork[]
): string {
  const finish = paused.operation
    ? `Finish it first: ${WORKTREE_MOVE_OPERATION_ENDS[paused.operation]}.`
    : 'Apply or drop them first.'
  const rest =
    nested.length > 0 ? nestedRepoRemovalMessage(nested) : `${NOTHING_LOST} ${FORCE_DELETE}`
  return `${PAUSED_OPERATION_REMOVAL_PREFIX} ${pausedOperationWords(paused)}. A delete would drop it. ${finish} ${rest}`
}

export function nestedRepoUncheckedMessage(reason: string): string {
  return `${NESTED_REPO_REMOVAL_PREFIX} could not be checked (${reason}). ${NOTHING_DELETED}`
}

const NOTHING_LOST = 'Nothing was deleted.'
const FORCE_DELETE =
  'A person can delete it anyway with Force Delete in the Orca window; --force does not.'
const NOTHING_DELETED = `The workspace snapshot does not keep their files, so nothing was deleted. Push that work or move it out, then delete again. ${FORCE_DELETE}`

/** Refusals only a person who read them may force past. */
export function isNestedRepoRemovalRefusal(message: string): boolean {
  return [
    NESTED_REPO_REMOVAL_PREFIX,
    PAUSED_OPERATION_REMOVAL_PREFIX,
    UNPLUGGED_DRIVE_REMOVAL_PREFIX
  ].some((prefix) => message.includes(prefix))
}
