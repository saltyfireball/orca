// BAD-1471 (FORK.md "Where work happens"): the receiving bot's name in a paired computer's "Handed to"
// row. Where that computer is one of this window's bot hosts and the handoff was admitted, the name
// opens the chat it went to, on that host; elsewhere it stays a name.
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_INLINE_NAME } from '@/components/native-chat/messages/events/native-chat-inline-chip'
import { useForkClientHandoffChat } from './use-fork-client-handoff-chat'
import { openForkWorkLink } from './native-chat-work-links'
import { botHostTarget } from '@/lib/bot-hosts'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export function ForkHandoffChatName({
  name,
  messageId,
  hostId
}: {
  name: string
  /** The handoff's mail; absent when it was not sent. */
  messageId: string | undefined
  /** This window's bot host for the receiving computer; null when it reaches none. */
  hostId: ExecutionHostId | null
}): React.JSX.Element {
  const t = useTranslate()
  const chatId = useForkClientHandoffChat(messageId, hostId)
  if (!chatId || !hostId) {
    return (
      <span className={NATIVE_CHAT_INLINE_NAME} title={name}>
        {name}
      </span>
    )
  }
  const label = t('fork.workPlace.handedChat', 'Open the chat {{name}} took it in', { name })
  return (
    <button
      type="button"
      data-fork-handoff-chat={chatId}
      title={label}
      aria-label={label}
      onClick={() => openForkWorkLink({ kind: 'chat', id: chatId }, label, botHostTarget(hostId))}
      className={cn(
        NATIVE_CHAT_INLINE_NAME,
        'rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
    >
      {name}
    </button>
  )
}
