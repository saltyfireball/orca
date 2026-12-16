// BAD-1868 (FORK.md "Who can approve a bot's tool requests in chat apps"): the Telegram side, one
// call so telegram-bridge-delivery.ts (at max-lines) carries one line in place of upstream's
// canActOnLocalConversation call.
import type { TelegramRoutedCallback } from '../../telegram/telegram-addressing'
import {
  canActOnLocalConversation,
  localSenderRole
} from '../../external-conversations/local-connector-admission'
import { forkApprovalRefusal } from '../../../shared/fork/bot-approvers'

/** `allowed` as upstream reads it (the owner or anyone on Who can ask may stop and answer), and
 *  the refusal a member's tap on an approval gets while the owner alone approves. */
export function forkTelegramTap(
  cb: Pick<TelegramRoutedCallback, 'bot' | 'botRef' | 'senderId'>,
  pending: { isApproval: boolean } | undefined
): { allowed: boolean; refusal: string | null } {
  const { bot, botRef, senderId } = cb
  const owner = botRef.ownerUserId
  const allowed = canActOnLocalConversation(bot, 'telegram', botRef.telegramBotId, owner, senderId)
  const role = localSenderRole(bot, 'telegram', botRef.telegramBotId, owner, senderId)
  return {
    allowed,
    refusal: allowed ? forkApprovalRefusal(bot, role, pending?.isApproval === true) : null
  }
}
