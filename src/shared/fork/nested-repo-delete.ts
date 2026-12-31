// BAD-2307 (FORK.md "A folder delete from a phone or a paired computer stops at a repository with
// work in it"): the refusal's words, shared by the host that refuses and the clients that ask again.
// An older phone shows the first 160 characters, so what would be lost comes first.
import { nestedRepoRows, type NestedRepoWork } from './nested-repo-removal'

const LOST = 'Not deleted, Git work would be lost: '
const UNCHECKED = 'Not deleted, Git work may be lost: '
const ADVICE = ' Push that work or move it out, then delete again.'
const PERSON = ' A person can delete it anyway in the Orca window or on a phone.'

export function nestedRepoDeleteMessage(found: readonly NestedRepoWork[]): string {
  return `${LOST}${nestedRepoRows(found)}.${ADVICE}${PERSON}`
}

export function nestedRepoDeleteUncheckedMessage(path: string, reason: string): string {
  return `${UNCHECKED}"${path}" could not be checked for repositories (${reason}).${ADVICE}${PERSON}`
}

/** What the host said would be lost, without its advice, for a second question; null for any other error. */
export function readNestedRepoDeleteRefusal(message: string | undefined): string | null {
  const start = [LOST, UNCHECKED].map((prefix) => message?.indexOf(prefix) ?? -1)
  const first = Math.max(...start)
  return first < 0 ? null : (message?.slice(first).split(ADVICE)[0] ?? null)
}
