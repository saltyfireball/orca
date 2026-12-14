// Fork hooks for upstream's BotSidebarChats.tsx, which sits at the 400-line limit, so its fork
// imports come through here (v1.4.309 merge): the recent chats window (BAD-658), hidden chats
// (BAD-669) and the title tells (BAD-1471). Since the v1.4.310 merge the listed chats are read here
// too, in one call.
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useNow } from '@/lib/window-activity/use-now'
import { forkBotChatRecent } from '../../../../shared/fork/bot-chat-listing'
import { forkSidebarChatTells } from '../../../../shared/fork/work-place'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { botSidebarListedChats } from '../../../../shared/bots/bot-sidebar-chat-groups'
import { useForkBotHiddenChats } from './use-fork-bot-hidden-chats'

export { ForkSidebarChatRowExtras } from './ForkSidebarChatRowExtras'

/** Upstream's listed chats with the fork's recent window (a chat ages out by the minute, and one the
 *  owner hid stays out until it needs the owner again), and what tells apart chats sharing a title. */
export function useForkListedChats(chats: readonly BotChatTreeChat[]) {
  const minutes = useAppStore((s) => s.settings?.forkBotChatRecentMinutes)
  const now = useNow(60_000)
  const hidden = useForkBotHiddenChats(chats)
  const forkRecent = useMemo(
    () => forkBotChatRecent({ forkBotChatRecentMinutes: minutes }, now, hidden),
    [minutes, now, hidden]
  )
  const listed = useMemo(() => botSidebarListedChats(chats, forkRecent), [chats, forkRecent])
  const forkTells = useMemo(() => forkSidebarChatTells(listed), [listed])
  return { listed, forkRecent, forkTells }
}
