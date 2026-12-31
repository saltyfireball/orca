// BAD-2317: marks the queued cards that ask for Plan while the running turn can still write.
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isAgentSessionProviderSwitchReleased } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionProviderChild } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { QueuedMessageRow } from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'

/** Whether an input to this chat now would join a turn outside Plan. */
export function forkJoinsOutsidePlan(
  adapter: Pick<StructuredAgentSessionAdapter, 'captureMessageSteeringInputs'>,
  sessionId: string,
  child: Pick<StructuredAgentSessionProviderChild, 'fence' | 'generation'> | null | undefined
): boolean {
  const live =
    child &&
    adapter.captureMessageSteeringInputs?.({
      sessionId,
      fence: child.fence,
      acquisitionGeneration: child.generation
    })
  return live?.kind === 'claude' && live.joinsOutsidePlan
}

const markedLists = new WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>()

/** The same list keeps the same marked list, so an unchanged queue publishes nothing. */
export function forkMarkPlanWaits(
  list: AgentSessionQueuedMessage[],
  rows: readonly QueuedMessageRow[],
  record: AgentSessionRecord | null,
  sources: WeakMap<AgentSessionQueuedMessage[], AgentSessionQueuedMessage[]>
): AgentSessionQueuedMessage[] {
  const known = markedLists.get(list)
  if (known) {
    return known
  }
  const picksApply = isAgentSessionProviderSwitchReleased()
  const waits = new Set(
    rows
      .filter(
        (row) =>
          row.state === 'waiting' &&
          !row.body.command &&
          (!picksApply || !row.targetSelection || row.targetSelection.agent === record?.provider) &&
          queuedCardTurnOptions(row, picksApply, record ?? undefined)?.interactionMode === 'plan'
      )
      .map((row) => row.messageId)
  )
  const marked = list.some((card) => waits.has(card.messageId))
    ? list.map((card) =>
        waits.has(card.messageId) ? { ...card, waitsForPlanTurn: true as const } : card
      )
    : list
  if (marked !== list) {
    sources.set(marked, sources.get(list) ?? list)
  }
  markedLists.set(list, marked)
  return marked
}
