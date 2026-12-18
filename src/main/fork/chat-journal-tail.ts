// The newest rows of a native chat, for fork features that judge a chat by its latest turn
// (boundary compaction, idle recovery). Upstream 1.4.261 moved the transcript to SQLite and dropped
// the host's whole-journal `journalCurrentRead`; its own readers page through `history`, so this
// reads the same tail page an attaching client reads first.
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HISTORY_MAX_LIMIT } from '../../shared/agent-session/agent-session-wire'
import { isAgentSessionRefusalError } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

export type ChatJournalTail = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

/** The newest page of rows (at most AGENT_SESSION_HISTORY_MAX_LIMIT) and its submissions. */
export async function readChatJournalTail(
  host: Pick<StructuredAgentSessionHost, 'history'>,
  sessionId: string
): Promise<ChatJournalTail> {
  const result = await host.history({
    sessionId,
    direction: 'tail',
    limit: AGENT_SESSION_HISTORY_MAX_LIMIT
  })
  return { items: result.page.items, submissions: result.page.submissions }
}

/** BAD-936: a history read refused as retryable "unavailable history", which the host does when a
 *  starting chat's live work moves under three captures in a row (a loaded machine). A reader asks
 *  again; a corrupt, newer-format or full-disk journal is not this and still throws. */
export function isRetryableHistoryRefusal(error: unknown): boolean {
  return (
    isAgentSessionRefusalError(error) &&
    error.refusal.code === 'agent_session_journal_unreadable' &&
    error.refusal.details?.reason === 'journalUnavailable'
  )
}

/** Waits before each new ask: the churn is a turn starting, which settles within a moment. */
const SETTLING_RETRY_MS = [50, 150, 400, 1000] as const

/** BAD-1946: the tail, asked again while the host refuses it as retryable unavailable history. A
 *  guard judges a turn start once, so a read that lost that race would leave a person's turn
 *  paused, or an agent's running, until the next 15 s sweep. Any other refusal throws at once. */
export async function readChatJournalTailSettled(
  host: Pick<StructuredAgentSessionHost, 'history'>,
  sessionId: string
): Promise<ChatJournalTail> {
  for (const waitMs of SETTLING_RETRY_MS) {
    try {
      return await readChatJournalTail(host, sessionId)
    } catch (error) {
      if (!isRetryableHistoryRefusal(error)) {
        throw error
      }
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
  return readChatJournalTail(host, sessionId)
}
