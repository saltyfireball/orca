// BAD-1471 (FORK.md "Where work happens"): the receiving bot's name in a paired computer's "Handed to"
// row. Where this window is that computer and the handoff was admitted, the name opens the chat it went
// to; elsewhere it stays a name.
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_INLINE_NAME } from '@/components/native-chat/messages/events/native-chat-inline-chip'
import { useForkClientHandoffChat } from './use-fork-client-handoff-chat'
import { openForkWorkLink } from './native-chat-work-links'

export function ForkHandoffChatName({
  name,
  messageId,
  here
}: {
  name: string
  /** The handoff's mail; absent when it was not sent. */
  messageId: string | undefined
  here: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const chatId = useForkClientHandoffChat(messageId, here)
  if (!chatId) {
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
      onClick={() => openForkWorkLink({ kind: 'chat', id: chatId }, label, { kind: 'local' })}
      className={cn(
        NATIVE_CHAT_INLINE_NAME,
        'rounded-sm underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
    >
      {name}
    </button>
  )
}
