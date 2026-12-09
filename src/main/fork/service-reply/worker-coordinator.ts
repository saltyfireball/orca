// Fork (BAD-1222): who coordinates a worker here. A Run coordinated from a paired machine names its
// coordinator only as `peer:peerconv_...`, so the start carries the coordinator's chat (and bot,
// BAD-1038) and this computer keeps the chat in a fork table, in memory and written through the
// fork tables queue (BAD-1645).
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import { forkTableWrite } from '../fork-tables/fork-tables-client'

const chats = new ForkKeyedTable<string>('coordinatorChat.load', (rows) =>
  loadedRows(rows).map((row) => [String(row.dispatch_id), String(row.chat_id)] as const)
)

/** Keeps the coordinator chat a start from a paired machine named; the first one stays. */
export function forkRecordCoordinatorChat(dispatchId: string, chat: string | undefined): void {
  if (!chat || chats.has(dispatchId)) {
    return
  }
  chats.set(dispatchId, chat)
  void forkTableWrite('coordinatorChat.record', [dispatchId, chat])
}

/** The coordinator chat a paired machine's start carried for that Dispatch. */
export function recordedCoordinatorChat(dispatchId: string): string | undefined {
  return chats.get(dispatchId)
}
