// BAD-2248 (FORK.md "A discard stops at a separate repository with work in it"): the refusal's words,
// shared by the host that refuses and the window that asks a person a second time.
import { nestedRepoRows, type NestedRepoWork } from './nested-repo-removal'

const NESTED_REPO_DISCARD_PREFIX = 'Separate Git repositories under'
const NOTHING_DELETED =
  ' Nothing there was deleted. Push that work or move it out, then discard again. A person can discard it anyway in the Orca window.'

export function nestedRepoDiscardMessage(path: string, found: readonly NestedRepoWork[]): string {
  return `${NESTED_REPO_DISCARD_PREFIX} "${path}" hold work a discard would lose: ${nestedRepoRows(found)}.${NOTHING_DELETED}`
}

export function nestedRepoDiscardUncheckedMessage(path: string, reason: string): string {
  return `${NESTED_REPO_DISCARD_PREFIX} "${path}" could not be checked (${reason}).${NOTHING_DELETED}`
}

/** The refusal without its advice, for the window's own second question; null for any other error. */
export function readNestedRepoDiscardRefusal(message: string | undefined): string | null {
  const start = message?.indexOf(NESTED_REPO_DISCARD_PREFIX) ?? -1
  return start < 0 ? null : (message?.slice(start).split(NOTHING_DELETED)[0] ?? null)
}
