// Whether the bot's chats have been read, for `useBotNow` (FORK.md "Needs you list"). Kept out of
// use-bot-chat-tree.ts so that upstream file stays within max-lines (v1.4.313 merge).
import type { Bot } from '../../../../shared/bot-types'
import { chatTreeRead } from '@/components/bots/chat-tree/use-bot-chat-tree'
import type { BotHostReadState } from '@/components/bots/hosts/use-bot-host-read'
import { useBotHostReadState } from '@/components/bots/hosts/use-bot-host-read-state'

/** Reads only while `useBotChatTree` keeps the chats open. */
export function useBotChatTreeState(bot: Bot | null): BotHostReadState {
  return useBotHostReadState(chatTreeRead, bot).state
}
