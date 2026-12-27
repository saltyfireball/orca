// BAD-1471 (FORK.md "Where work happens"): a handoff sent to a bot on a paired computer (`send
// --on-client`) is admitted there as that bot's own mail, under the same message id, into the chat it
// runs in. Where that computer is one of this window's bot hosts, its record names that chat, so the
// card's "Handed to" row opens it. Read again on each of its bots' changes until the handoff is admitted.
import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botHostTarget } from '@/lib/bot-hosts'
import type { BotRequestCardReading } from '../../../../shared/bots/requests/bot-request-card'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

/** The chat on `hostId` the handoff went to; null until it is admitted there, or with no host. */
export function useForkClientHandoffChat(
  messageId: string | undefined,
  /** This window's bot host for the receiving computer; null when it reaches none. */
  hostId: ExecutionHostId | null
): string | null {
  const [chat, setChat] = useState<{ key: string; chatId: string } | null>(null)
  const key = `${hostId}\u0000${messageId}`
  const found = chat !== null && chat.key === key
  useEffect(() => {
    if (!messageId || !hostId || found) {
      return
    }
    let live = true
    const read = (): void =>
      void callRuntimeRpc<BotRequestCardReading>(botHostTarget(hostId), 'bots.request.outcome', {
        messageId
      })
        .then((result) => {
          if (live && result.chatId) {
            setChat({ key, chatId: result.chatId })
          }
        })
        .catch(() => {})
    read()
    const stop = onBotsChanged(read, hostId)
    return () => {
      live = false
      stop()
    }
  }, [messageId, hostId, found, key])
  return found ? chat.chatId : null
}
