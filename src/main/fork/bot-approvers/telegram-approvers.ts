// BAD-1868 (FORK.md "Who can approve a bot's tool requests in chat apps"): the Telegram side, one
// call so telegram-bridge-delivery.ts (at max-lines) carries one line in place of upstream's
// canActOnLocalConversation call.
import type { TelegramRoutedCallback } from '../../telegram/telegram-addressing'
import {
  canActOnLocalConversation,
  localSenderRole
} from '../../external-conversations/local-connector-admission'
import { forkApprovalRefusal } from '../../../shared/fork/bot-approvers'
import { forkOwnersAnswer } from './person-only-forms'

/** `allowed` as upstream reads it (the owner or anyone on Who can ask may stop and answer), the
 *  refusal a member's tap on an approval gets while the owner alone approves, and the tap's answer. */
export function forkTelegramTap(
  cb: Pick<TelegramRoutedCallback, 'bot' | 'botRef' | 'senderId'>,
  pending: { isApproval: boolean; personOnly?: true } | undefined
): {
  allowed: boolean
  refusal: string | null
  owned: (optionId: string) => ReturnType<typeof forkOwnersAnswer>
} {
  const { bot, botRef, senderId } = cb
  const owner = botRef.ownerUserId
  const allowed = canActOnLocalConversation(bot, 'telegram', botRef.telegramBotId, owner, senderId)
  const role = localSenderRole(bot, 'telegram', botRef.telegramBotId, owner, senderId)
  const isApproval = pending?.isApproval === true
  return {
    allowed,
    refusal: allowed ? forkApprovalRefusal(bot, role, isApproval, pending?.personOnly) : null,
    // BAD-1921: a person-only form's answer says whether the owner tapped it.
    owned: (optionId) => forkOwnersAnswer(optionId, pending?.personOnly, role === 'owner')
  }
}
