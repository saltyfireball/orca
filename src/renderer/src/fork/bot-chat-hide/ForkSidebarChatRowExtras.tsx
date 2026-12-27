// The fork's pieces of a bot chat row in the sidebar, for upstream's BotSidebarChats.tsx: the title
// tell after the name (BAD-1471), and the hover x that hides the chat (BAD-669), which since v1.4.320
// sits with upstream's menu button over the row's end.
import React from 'react'
import type { BotChatTreeChat } from '../../../../shared/bots/chat-tree/bot-chat-tree'
import { ForkSidebarChatTell } from '@/fork/work-place/ForkSidebarChatTell'
import { ForkBotChatHideButton } from './ForkBotChatRowMenu'

export function ForkSidebarChatRowExtras({
  tell
}: {
  tell: string | null
}): React.JSX.Element | null {
  return tell ? <ForkSidebarChatTell tell={tell} /> : null
}

/** The row's controls: the hide x before upstream's menu button. */
export function ForkSidebarChatRowControls({
  chat,
  children
}: {
  chat: BotChatTreeChat
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="flex items-center">
      <ForkBotChatHideButton chat={chat} />
      {children}
    </span>
  )
}
