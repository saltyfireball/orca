// BAD-1587 (FORK.md "Fleet view"): `orca agent read --json` gives each chat message its journal row
// id, so a bot can name the owner's message to `--owner-message` from either read command.
import type { AgentReadEntry } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

/** The entry with its row's id when it is a message read from that row. */
export function forkAgentReadRowId(
  entry: AgentReadEntry,
  item: AgentJournalRenderItem
): AgentReadEntry {
  return entry.kind === 'message' && item.body.kind === 'message'
    ? { ...entry, id: item.itemId }
    : entry
}
