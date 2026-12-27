// Fork hooks for upstream's BotSidebarChats.tsx, which sits at the 400-line limit, so its fork
// imports come through here (v1.4.309 merge): the recent chats window (BAD-658), hidden chats
// (BAD-669) and the title tells (BAD-1471). Since the v1.4.310 merge the listed chats are read here
// too, in one call.
import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNow } from '@/lib/window-activity/use-now'
import { forkBotChatRecent } from '../../../../shared/fork/bot-chat-listing'
import { forkSidebarChatTells } from '../../../../shared/fork/work-place'
import type { BotChatTreeChat } from '../../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotRowLineChat } from '../../../../shared/bots/sidebar/bot-row-line'
import { botSidebarListedChats } from '../../../../shared/bots/sidebar/bot-sidebar-chat-groups'
import { useForkBotHiddenChats } from './use-fork-bot-hidden-chats'

export { ForkSidebarChatRowControls, ForkSidebarChatRowExtras } from './ForkSidebarChatRowExtras'
export { forkBotChatCanDismiss } from '../../../../shared/fork/bot-chat-hide'
// Upstream's live line reads, passed on so BotSidebarChats.tsx stays within its limit (v1.4.313).
export {
  botLiveWorkspaceIds,
  type BotLineLive
} from '../../../../shared/bots/sidebar/bot-sidebar-chat-groups'

/** Upstream's listed chats with the fork's recent window (a chat ages out by the minute, and one the
 *  owner hid stays out until it needs the owner again), and what tells apart chats sharing a title. */
export function useForkListedChats(
  chats: readonly BotChatTreeChat[],
  ownChats: readonly BotRowLineChat[] | undefined
) {
  const minutes = useAppStoreKey('settings', (settings) => settings?.forkBotChatRecentMinutes)
  const now = useNow(60_000)
  const hidden = useForkBotHiddenChats(chats)
  const forkRecent = useMemo(
    () => forkBotChatRecent({ forkBotChatRecentMinutes: minutes }, now, hidden),
    [minutes, now, hidden]
  )
  const listed = useMemo(
    () => botSidebarListedChats(chats, ownChats, forkRecent),
    [chats, ownChats, forkRecent]
  )
  const forkTells = useMemo(() => forkSidebarChatTells(listed), [listed])
  return { listed, forkTells }
}

/** A row's view with its title tell (BAD-1471), so the row reads it without a prop of its own. */
export function withTell<V extends { chat: { chatId: string } }>(
  view: V,
  tells: ReadonlyMap<string, string>
): V & { tell: string | null } {
  return { ...view, tell: tells.get(view.chat.chatId) ?? null }
}
