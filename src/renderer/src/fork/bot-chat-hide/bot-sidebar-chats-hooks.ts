// Fork hooks for upstream's BotSidebarChats.tsx, which sits at the 400-line limit, so its fork
// imports come through here (v1.4.309 merge): the recent chats window (BAD-658), hidden chats
// (BAD-669) and the title tells (BAD-1471).
export { useNow } from '@/lib/window-activity/use-now'
export { forkBotChatRecent } from '../../../../shared/fork/bot-chat-listing'
export { useForkBotHiddenChats } from './use-fork-bot-hidden-chats'
export { ForkBotChatHideButton } from './ForkBotChatRowMenu'
export { ForkSidebarChatTell } from '@/fork/work-place/ForkSidebarChatTell'
export { forkSidebarChatTells } from '../../../../shared/fork/work-place'
