// BAD-1621 (FORK.md "Auto-close finished bot chats"): when the owner last typed into a chat, read
// from the chat's journal, not from its last turn. A chat's record keeps one turn, its last; when
// mail or an automation turn followed the owner's message, that last turn was the mail and the
// closers forgot the owner was there. This walks the chat's user messages newest first and answers
// the newest one a person typed: a message with no `from` (another agent's mail, a task, an agent's
// `orca agent send`), no Orca origin (a connector delivery, an automation run, the bot's first turn,
// a take-over), not Orca's own idle compact and not typed by an agent.
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlScope } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'

// journal-domain-consumer-reads.ts (at max-lines) takes seven of its upstream imports through this one.
export { readJournalDomainLatestTaskList } from '../../native-chat/agent-session-journal/journal-domain-latest-task-list'
export { readJournalDomainBotMemorySources } from '../../native-chat/agent-session-journal/chat-reads/journal-domain-bot-memory-sources'
export { firstStructuredChatNamingPrompt } from '../../../shared/native-chat/transcript/structured-chat-naming-eligibility'
export { automationResultNoteOf } from '../../../shared/bots/automations/bot-automation-result-note'
export { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
export { journalDomainContextHead } from '../../native-chat/agent-session-journal/continuation/journal-sql-continuation-context'
export { journalDomainQueueRow } from '../../native-chat/agent-session-journal/journal-domain-queue-rows'

/** User messages read before giving up: older than this many, the owner's line is long past. */
export const FORK_OWNER_TYPED_SCAN_LIMIT = 256
const PAGE = 32

/** The owner's own message: typed by a person in Orca, not mail, not Orca's. */
export function forkIsOwnerMessage(item: AgentJournalRenderItem): boolean {
  const body = item.body
  return (
    body.kind === 'message' &&
    body.role === 'user' &&
    body.from === undefined &&
    // A card answer is the owner's click; every other origin is Orca or an outside sender.
    (body.origin === undefined || body.origin === 'card-answer') &&
    body.command?.idle !== true &&
    body.typedBy?.by !== 'agent'
  )
}

const SQL = `SELECT ordinal, payload_json
  FROM journal_items INDEXED BY journal_items_user_message
  WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
    AND root=1 AND ordinal<? ORDER BY ordinal DESC LIMIT ${PAGE}`

/** When the owner last typed into the chat at or after `sinceMs`, or null. Bounded: newest first,
 *  stops at the first message older than `sinceMs` or after the scan limit. */
export function readForkJournalOwnerTypedAt(
  scope: JournalSqlScope,
  sinceMs: number
): number | null {
  const statement = scope.db.prepare(SQL)
  let before = Number.MAX_SAFE_INTEGER
  let scanned = 0
  for (;;) {
    const rows = statement.all(...scope.prefix, before)
    for (const row of rows) {
      const read = scope.examined(row)
      before = Number(read.ordinal)
      const item = scope.decode<AgentJournalRenderItem>(String(read.payload_json))
      if (item.observedAt < sinceMs || ++scanned > FORK_OWNER_TYPED_SCAN_LIMIT) {
        return null
      }
      if (forkIsOwnerMessage(item)) {
        return item.observedAt
      }
    }
    if (rows.length < PAGE) {
      return null
    }
  }
}
