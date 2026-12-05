// BAD-1471 (FORK.md "Where work happens"): a handoff sent to a bot on a paired computer (`send
// --on-client`) is admitted there as that bot's own mail, under the same message id, into the chat it
// runs in. Where this window is that computer, its own host's record names that chat, so the card's
// "Handed to" row opens it. Read again on each of its bots' changes until the handoff is admitted.
import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotRequestCardReading } from '../../../../shared/bots/bot-request-card'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

const LOCAL = { kind: 'local' } as const

/** The chat on this computer the handoff went to; null until it is admitted here, or elsewhere. */
export function useForkClientHandoffChat(
  messageId: string | undefined,
  /** The handoff went to this window's own computer. */
  here: boolean
): string | null {
  const [chat, setChat] = useState<{ messageId: string; chatId: string } | null>(null)
  const found = chat !== null && chat.messageId === messageId
  useEffect(() => {
    if (!messageId || !here || found) {
      return
    }
    let live = true
    const read = (): void =>
      void callRuntimeRpc<BotRequestCardReading>(LOCAL, 'bots.request.outcome', { messageId })
        .then((result) => {
          if (live && result.chatId) {
            setChat({ messageId, chatId: result.chatId })
          }
        })
        .catch(() => {})
    read()
    const stop = onBotsChanged(read, LOCAL_EXECUTION_HOST_ID)
    return () => {
      live = false
      stop()
    }
  }, [messageId, here, found])
  return found ? chat.chatId : null
}
