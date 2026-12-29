// BAD-2165: the shares a teammate's message came through. Types only: the journal's worker loads this,
// and its bundle has a size limit.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'

export type ForkMessageShares = { shares?: { botId: string; accountId: string }[] }

/** Every share the cards joined into one message came through. */
export function forkCombinedShares(
  cards: readonly { body: Pick<AgentJournalMessageItem, 'typedBy'> }[]
): ForkMessageShares {
  const all = cards.flatMap(({ body }) => forkMessageShares(body.typedBy))
  const shares = all.filter(
    (one, index) =>
      all.findIndex((each) => each.botId === one.botId && each.accountId === one.accountId) ===
      index
  )
  return shares.length > 0 ? { shares } : {}
}

export const forkMessageShares = (typedBy: AgentJournalTypedBy | undefined) =>
  typedBy && typedBy.by !== 'host' && typedBy.own !== true ? (typedBy.shares ?? []) : []
