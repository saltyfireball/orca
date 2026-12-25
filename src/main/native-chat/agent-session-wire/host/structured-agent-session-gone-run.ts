// Moved unchanged out of structured-agent-session-conversation-open.ts, which re-exports it, so
// that file stays within max-lines with the fork's chat-survive hooks (v1.4.313 merge, BAD-1940).
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'

/** A chat whose last run ended while no agent of this app held it. */
export type StructuredAgentSessionGoneRun = {
  record: AgentSessionConversationView
  journal: AgentSessionJournal
  /** Present when the host admits a running root for gone-run catch-up. */
  runningItem?: AgentJournalRenderItem
  logger: StructuredAgentSessionHostDeps['logger']
  assertCurrent?: () => void
  /** The history read shows the chat's context was compacted. */
  onCompacted?: () => Promise<void>
  /** Aborted when the chat closes or the host stops. */
  signal?: AbortSignal
}
