// Fork (BAD-1152, FORK.md "Custom ACP agents"): a custom ACP agent's turn keeps what the person
// typed as its own prompt blocks. Orca's notes and the earlier stopped messages ride as separate
// leading blocks, and `typed` names exactly the blocks typed in this send. Other agents keep the
// joined text.
import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTypedBy } from '../../agent-session/journal/agent-journal-typed-by'
import {
  STOPPED_MESSAGE_INTERRUPTED_MARKER,
  type OwedStoppedMessage
} from '../../agent-session/lifecycle/stopping/agent-session-stopped-history'

/** The first and last prompt block typed in this send. */
export type ForkTypedBlocks = { from: number; to: number }

/** BAD-1166: a carried stopped message's blocks, with where the host recorded it was typed. */
export type ForkCarriedBlocks = ForkTypedBlocks & { typedBy?: AgentJournalTypedBy }

export type ForkCustomAcpTurn = {
  body: AgentJournalMessageItem
  typed?: ForkTypedBlocks
  carried?: ForkCarriedBlocks[]
}

/** `body` with `lead` (Orca's notes, in the order they ride) and each stopped message (with the
 *  record of its Stop, as the joined text has it) ahead of its own blocks, each a block. */
export function forkCustomAcpTurnOf(
  body: AgentJournalMessageItem,
  lead: readonly string[],
  stopped: readonly OwedStoppedMessage[] = []
): ForkCustomAcpTurn {
  const notes = lead.filter((text) => text.length > 0)
  // Owed messages always have words, so each is exactly one block.
  const carried = stopped.map(({ typedBy }, index) => ({
    from: notes.length + index,
    to: notes.length + index,
    ...(typedBy ? { typedBy } : {})
  }))
  const leading = [
    ...notes,
    ...stopped.map((entry) => `${entry.words}\n\n${STOPPED_MESSAGE_INTERRUPTED_MARKER}`)
  ]
  const blocks = [...leading.map((text) => ({ type: 'text' as const, text })), ...body.blocks]
  return {
    body: { ...body, blocks },
    ...(body.blocks.length > 0 ? { typed: { from: leading.length, to: blocks.length - 1 } } : {}),
    ...(carried.length > 0 ? { carried } : {})
  }
}
