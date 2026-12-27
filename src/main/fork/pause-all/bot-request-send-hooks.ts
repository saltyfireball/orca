// Fork hooks for bot-request-send.ts, which sits at max-lines (v1.4.305 merge): Pause all's next
// step for a sent request, the launch queue's wait for a new chat, a service sender's fields, and
// that file's own held-chat import, through one namespace import.
export { forkPauseAllSentNext as pauseAllNext } from './pause-all-bot-mail'
export { withForkNewChatWait } from '../agent-queue/new-chat-wait'
export type { ForkServiceSent } from '../service-reply/service-reply-to'
import type { HeldChat } from '../../bots/chats/bot-held-chat-request'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'

export { failureHeldChat } from '../../bots/chats/bot-held-chat-request'
/** The chat a failed turn holds, or none. */
export type MaybeHeldChat = HeldChat | null

/** Fork (BAD-1140): a group member's mail is held to the session its address resolved to, so a
 *  `run:<id>` address counts too. */
export function toGroupMember(to: string, chat: string | null | undefined): boolean {
  return to.includes('bot-group-member-') || isBotGroupMemberSession(chat)
}
