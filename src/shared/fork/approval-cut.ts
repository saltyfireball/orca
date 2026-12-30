// Fork BAD-2241: an approval whose card cannot show all of the request says how much is missing and
// offers no answer that outlives this one request.
import type { AgentJournalApprovalItem } from '../agent-session/journal/agent-session-journal-types'

const characters = (text: string): number => Array.from(text).length

/** How many characters of `full` its cut copy leaves out; the copy may end in a mark of its own. */
export function forkCutCharacters(full: string, shown: string): number {
  if (full === shown) {
    return 0
  }
  let kept = 0
  while (kept < shown.length && full[kept] === shown[kept]) {
    kept += 1
  }
  return characters(full.slice(kept))
}

/** `body` with `missing` more characters counted as not shown; without any it is `body` itself. */
export function forkApprovalWithCut(
  body: AgentJournalApprovalItem,
  missing: number
): AgentJournalApprovalItem {
  return missing === 0
    ? body
    : {
        ...body,
        options: body.options.filter(({ intent }) => intent !== 'allow_always'),
        forkCut: (body.forkCut ?? 0) + missing
      }
}
