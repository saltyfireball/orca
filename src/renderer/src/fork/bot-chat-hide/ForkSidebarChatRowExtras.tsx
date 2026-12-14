// The fork's pieces after a bot chat row's title in the sidebar, as one element in upstream's
// BotSidebarChats.tsx, which sits at its line budget (v1.4.310 merge): the title tell (BAD-1471)
// and the hover x that hides the chat (BAD-669).
import React from 'react'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { ForkSidebarChatTell } from '@/fork/work-place/ForkSidebarChatTell'
import { ForkBotChatHideButton } from './ForkBotChatRowMenu'

export function ForkSidebarChatRowExtras({
  tell,
  chat
}: {
  tell: string | null
  chat: BotChatTreeChat
}): React.JSX.Element {
  return (
    <>
      {tell ? <ForkSidebarChatTell tell={tell} /> : null}
      <ForkBotChatHideButton chat={chat} />
    </>
  )
}
