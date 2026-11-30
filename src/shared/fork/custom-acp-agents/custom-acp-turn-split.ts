// Fork (BAD-1152, FORK.md "Custom ACP agents"): a custom ACP agent's turn keeps what the person
// typed as its own prompt blocks. Orca's notes and the earlier stopped messages ride as separate
// leading blocks, and `typed` names exactly the blocks typed in this send. Other agents keep the
// joined text.
import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'
import {
  STOPPED_MESSAGE_INTERRUPTED_MARKER,
  type OwedStoppedMessage
} from '../../agent-session/lifecycle/stopping/agent-session-stopped-history'

/** The first and last prompt block typed in this send. */
export type ForkTypedBlocks = { from: number; to: number }

export type ForkCustomAcpTurn = { body: AgentJournalMessageItem; typed?: ForkTypedBlocks }

/** `body` with `lead` (Orca's notes, in the order they ride) and each stopped message (with the
 *  record of its Stop, as the joined text has it) ahead of its own blocks, each a block. */
export function forkCustomAcpTurnOf(
  body: AgentJournalMessageItem,
  lead: readonly string[],
  stopped: readonly OwedStoppedMessage[] = []
): ForkCustomAcpTurn {
  const notes = [
    ...lead,
    ...stopped.map((entry) => `${entry.words}\n\n${STOPPED_MESSAGE_INTERRUPTED_MARKER}`)
  ].filter((text) => text.length > 0)
  const blocks = [...notes.map((text) => ({ type: 'text' as const, text })), ...body.blocks]
  return {
    body: { ...body, blocks },
    ...(body.blocks.length > 0 ? { typed: { from: notes.length, to: blocks.length - 1 } } : {})
  }
}
