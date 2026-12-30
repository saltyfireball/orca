// BAD-2233 (FORK.md "Turn checkpoints"): files a chat's rewind would delete although nothing shows that
// the agent made them, or change back although nothing shows that it changed them. The host lists them,
// the person agrees by name.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { PERSON_ASK_HIDDEN_CHARACTERS } from './pairing-person-ask-text'

/** Names listed in a question, an answer or a notice; a rewind keeps any file past it. */
export const FORK_REWIND_MAX_NAMES = 200
const NAMED = 5

export type ForkRewindUnsureFile = {
  /** From the chat's folder, with forward slashes. */
  path: string
  /** The message's snapshot does not have it, so a rewind deletes it; otherwise it is changed back. */
  deletes: boolean
}

export type ForkRewindUnsure = {
  filesUnsure?: ForkRewindUnsureFile[]
  /** How many more there are than `filesUnsure` names. */
  filesUnsureMore?: number
  /** Files that are all the agent's work, which a rewind deletes without asking. */
  filesAgentMade?: string[]
  filesAgentMadeMore?: number
  /** The host did not get through the folder; a rewind keeps the files missing above. */
  filesListCut?: boolean
}

/** Only sent to a host that listed `filesUnsure`: an older one refuses the field. */
export const ForkRewindAgreedFiles = lazyZodSchema(() =>
  z.array(z.string().min(1).max(4096)).min(1).max(FORK_REWIND_MAX_NAMES).optional()
)

/** A file name as text: characters that hide or reorder others are shown as `?`. */
export function forkRewindShownName(path: string): string {
  return path.replace(PERSON_ASK_HIDDEN_CHARACTERS, '?')
}

export function forkRewindNames(paths: readonly string[], unnamed = 0): string {
  const more = Math.max(0, paths.length - NAMED) + unnamed
  return `${paths.slice(0, NAMED).map(forkRewindShownName).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** What a chat says after a rewind that kept such files. */
function forkRewindKeptText(paths: readonly string[], unnamed = 0): string {
  const why =
    paths.length + unnamed === 1
      ? 'it may be yours or was not listed'
      : 'they may be yours or were not listed'
  return `Kept, as ${why}: ${forkRewindNames(paths, unnamed)}.`
}

/** The names the person agreed to, for the rewind's request. */
export function forkRewindAgreed(
  answer: boolean | { confirmed: boolean; restoreFiles?: boolean; agreedFiles?: string[] }
): { agreedFiles?: string[] } {
  return typeof answer === 'object' && answer.restoreFiles && answer.agreedFiles?.length
    ? { agreedFiles: answer.agreedFiles }
    : {}
}

/** Says which files a finished rewind kept; false when it kept none. */
export function forkRewindTellKept(
  outcome: { kind: string; value?: { filesHandMade?: string[]; filesHandMadeMore?: number } },
  notify: { message: (text: string) => void }
): boolean {
  const kept = outcome.kind === 'done' ? outcome.value?.filesHandMade : undefined
  if (!kept?.length) {
    return false
  }
  notify.message(forkRewindKeptText(kept, outcome.value?.filesHandMadeMore))
  return true
}
