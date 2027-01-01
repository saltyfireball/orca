// BAD-2361: whether a failed turn ended on a full context. Every further message fails there too, so
// other agents' mail waits in the chat's queue until it is compacted, cleared or continued.
import type { JournalSqlScope } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'

const FAILURE_KIND = `json_extract(payload_json,'$.body.failure.kind')`

/** The turn's last named failure decides: a retry still under way names none. */
export function forkTurnEndedContextFull(scope: JournalSqlScope, turnItemId: string): boolean {
  const row = scope.db
    .prepare(`SELECT ${FAILURE_KIND} AS failure FROM journal_items INDEXED BY journal_items_stop_turn
      WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=? AND turn_item_id IS NOT NULL
        AND root=1 AND kind='status' AND json_valid(payload_json)
        AND ${FAILURE_KIND} IS NOT NULL AND ${FAILURE_KIND}<>'providerRetrying'
      ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT 1`)
    .get(...scope.prefix, turnItemId)
  return row?.failure === 'contextFull'
}
