import { answerByTyping } from '../external-conversations/connector-typed-answer'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { forkMayRefuse } from '../fork/bot-approvers/typed-refusal'
import { canActOnLocalConversation, localSenderRole } from '../local-connectors/sender-role'
import { hasLarkMessageAttachments } from './lark-attachments'
import { buildConnectorAsker, replyLarkNote } from './lark-bridge-delivery'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { retireLarkPrompts } from './lark-prompt-delivery'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRouter } from './lark-router'
import type { LarkPendingPrompt, LarkRoutedMessage } from './lark-router-types'

export async function answerLarkByTyping(input: {
  routed: LarkRoutedMessage
  client: LarkRestClient | null
  seam: ExternalConversationSeam | null
  host: ExternalConversationHost
  router: LarkRouter
  onAnswered: (card: LarkPendingPrompt) => void
}): Promise<boolean> {
  const { routed, client, seam, router } = input
  const { app, bot, event, text } = routed
  // A new request in a group has no chat yet, so no question either.
  const containerId = routed.isGroup ? routed.existingThreadId : (event.threadId ?? event.chatId)
  if (!containerId || !client || !seam) {
    return false
  }
  // Lark marks a topic's plain messages as replies to its first one, whatever stands in between.
  const topicRoot = event.threadId ? event.rootId : undefined
  const externalId = larkConversationExternalId(app.appId, containerId)
  // Only what a person typed: no file, forwarded bundle or card.
  const typedHere =
    !routed.via &&
    event.senderType === 'user' &&
    (event.msgType === 'text' || event.msgType === 'post') &&
    !hasLarkMessageAttachments(event.msgType, event.content)
  const who = ['lark', app.appId, app.ownerOpenId, event.senderOpenId] as const
  return answerByTyping({
    ...input,
    seam,
    cards: router.promptCards,
    key: { source: 'lark', externalId },
    deliveryId: event.messageId,
    message: {
      text,
      asker: buildConnectorAsker(routed),
      reply: {
        account: larkReplyAccount(app.appId),
        ...(app.installationId ? { bindingId: app.installationId } : {})
      }
    },
    // Fork (BAD-2155): a reply to the approval's own card, from someone its buttons take. A card that
    // opened the topic is left out: every plain message there names it.
    refusing:
      typedHere &&
      event.parentId &&
      event.parentId !== topicRoot &&
      forkMayRefuse(bot, localSenderRole(bot, ...who))
        ? router.promptCards.forkOpen(
            externalId,
            (card) => card.forkRefuse !== undefined && card.openMessageId === event.parentId
          )
        : undefined,
    mayAnswer: (card) =>
      typedHere &&
      Number(event.createTime) >= Number(card.sentAt) &&
      [undefined, card.openMessageId, topicRoot].includes(event.parentId || undefined) &&
      canActOnLocalConversation(bot, ...who),
    retire: (cards, why) => {
      cards.forEach(input.onAnswered)
      return retireLarkPrompts(client, cards, why)
    },
    say: (notice) => replyLarkNote(client, event.messageId, notice)
  })
}
