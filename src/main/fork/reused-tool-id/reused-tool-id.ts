// Fork BAD-2263: some models number their tool calls anew each turn (functions.bash:0), so one id names
// several calls. The first keeps the plain row key; the call of a later turn has `#2`, `#3` and so on.
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalTimelineView } from '../../native-chat/agent-session-journal/writing/journal-timeline-view'

/** `starts`: the provider announced a new call in this turn; `continues`: an update names a call. */
export type ForkReusableToolId = 'starts' | 'continues'

type View = Pick<JournalTimelineView, 'item' | 'itemBody' | 'newestWithKeyPrefix' | 'withKeyPrefix'>
type LegacyIdentity = Extract<AgentJournalItemIdentity, { provider: 'legacy' }>

/** Room for the number in a row's identity and its key, which the writer picks after space is reserved. */
export const FORK_REUSED_ID_BYTES = 64

const NUMBER_MARK = encodeURIComponent('#')

function numbered(identity: LegacyIdentity, number: number): LegacyIdentity {
  return number < 2 ? identity : { ...identity, recordId: `${identity.recordId}#${number}` }
}

const inTurn = (row: AgentJournalRenderItem, turnItemId: string): boolean =>
  row.turnScope?.kind === 'turn' && row.turnScope.turnItemId === turnItemId

function stillRuns(view: View, { body, turnScope }: AgentJournalRenderItem): boolean {
  if (body.kind !== 'tool-call' || body.state !== 'running' || turnScope?.kind !== 'turn') {
    return false
  }
  return readAgentJournalTurn(view.itemBody(turnScope.turnItemId) ?? undefined)?.state === 'running'
}

/** The number of the row that `itemId`'s call has in this turn, among the calls that share its id. */
function rowNumber(
  view: View,
  itemId: string,
  placement: AgentJournalTurnScope,
  use: ForkReusableToolId
): number {
  const first = view.item(itemId)
  if (!first || placement.kind !== 'turn' || inTurn(first, placement.turnItemId)) {
    return 1
  }
  const prefix = `${itemId}${NUMBER_MARK}`
  const numberOf = (row: AgentJournalRenderItem) => Number(row.itemId.slice(prefix.length))
  const newest = view.newestWithKeyPrefix(prefix)
  if (newest && inTurn(newest, placement.turnItemId)) {
    return numberOf(newest)
  }
  let highest = 1
  if (newest) {
    for (const row of view.withKeyPrefix(prefix)) {
      if (inTurn(row, placement.turnItemId)) {
        return numberOf(row)
      }
      highest = Math.max(highest, numberOf(row))
    }
  }
  return use === 'starts' && !stillRuns(view, newest ?? first) ? highest + 1 : highest
}

/** The row an event about a tool call belongs to. */
export function forkReusedToolRow(
  view: View,
  identity: AgentJournalItemIdentity,
  placement: AgentJournalTurnScope,
  use: ForkReusableToolId
): AgentJournalItemIdentity {
  return identity.provider === 'legacy'
    ? numbered(identity, rowNumber(view, agentJournalItemKey(identity), placement, use))
    : identity
}

/** The row that places what goes with a call (its approval): this turn's call of that id, when it has one. */
export function forkReusedScopeRow(
  view: View,
  itemId: string,
  placement: AgentJournalTurnScope
): AgentJournalRenderItem | null {
  const number = rowNumber(view, itemId, placement, 'continues')
  const row = number > 1 ? view.item(`${itemId}${NUMBER_MARK}${number}`) : null
  return row && placement.kind === 'turn' && inTurn(row, placement.turnItemId)
    ? row
    : view.item(itemId)
}

/** Each replayed turn is translated alone, so repeats are numbered here, as the live chat numbered them. */
export function forkNumberReplayedToolRows<
  T extends { source: { turn: string }; items: { identity: AgentJournalItemIdentity }[] }
>(candidates: readonly T[]): T[] {
  const turnsOf = new Map<string, string[]>()
  return candidates.map((candidate) => ({
    ...candidate,
    items: candidate.items.map((item) => {
      const { identity } = item
      if (identity.provider !== 'legacy' || !TOOL_RECORD.test(identity.recordId)) {
        return item
      }
      const key = agentJournalItemKey(identity)
      const turns = turnsOf.get(key) ?? []
      turnsOf.set(key, turns)
      if (!turns.includes(candidate.source.turn)) {
        turns.push(candidate.source.turn)
      }
      return {
        ...item,
        identity: numbered(identity, turns.indexOf(candidate.source.turn) + 1)
      }
    })
  }))
}

/** A root turn's call or its diff, as `spellProviderTimelineKey` writes them. */
const TOOL_RECORD = /^item:p:[^:]*:(?:[^:/]*\/)?(?:tool|diff)%3A/
