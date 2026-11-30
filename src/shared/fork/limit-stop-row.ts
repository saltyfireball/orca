// Limit stops (FORK.md, BAD-1266): a usage-limit row's limit with the provider's own words for it,
// which the host's cut read carries so a stop can say which limit it was. Pure.
import { readAgentSessionFailureFact } from '../agent-session/failures/agent-session-failure'
import type {
  AgentSessionUsageLimit,
  AgentSessionUsageLimitWindow
} from '../agent-session/failures/agent-session-usage-limit'
import { isRootAgentJournalItem } from '../agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'

/** A usage-limit row's limit with the provider's own words for it. */
export type ForkUsageLimitOfRow = AgentSessionUsageLimit & { text?: string }

/** The limit a usage-limit row reports, with its provider text; null for any other row. */
export function forkUsageLimitOfRow(item: AgentJournalRenderItem): ForkUsageLimitOfRow | null {
  if (!isRootAgentJournalItem(item) || item.body.kind !== 'status') {
    return null
  }
  const fact = readAgentSessionFailureFact(item.body.failure)
  if (fact?.kind !== 'usageLimitReached') {
    return null
  }
  const text = fact.detail?.text.trim()
  return { ...fact.usageLimit, ...(text ? { text } : {}) }
}

/** The cut fields a stop reads beyond the stock ones: which limit, in the provider's words. */
export function forkUsageLimitCutFacts(limit: ForkUsageLimitOfRow): {
  window?: AgentSessionUsageLimitWindow
  limitText?: string
} {
  return {
    ...(limit.window ? { window: limit.window } : {}),
    ...(limit.text ? { limitText: limit.text } : {})
  }
}
