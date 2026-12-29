// BAD-2155 (FORK.md "Refuse a tool request with words from a chat app"): a reply typed to an approval's
// own message in Telegram, Feishu or Lark refuses it, as Deny and send does in Orca. The words go with
// the refusal where the agent takes them (Claude), else on as the next message (Codex).
import type {
  AgentJournalApprovalItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  APPROVAL_DECLINE_WORDS_MAX_LENGTH,
  approvalDeclineOptionId
} from '#shared/agent-session/requests/prompts/agent-session-approval-decline'
import type { ForkRefuseByReply } from '#shared/agent-status/contracts/agent-pending-prompt'
import { forkApprovalRefusal } from '#shared/fork/bot-approvers'
import type {
  ConnectorPromptCards,
  PromptCardRetirement
} from '../../external-conversations/connector-prompt-cards'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import type {
  ConnectorMessage,
  ConversationKey
} from '../../external-conversations/external-conversation-types'

/** Orca's line on the card, so nobody takes a typed "yes" for an approval. */
export const FORK_REFUSE_HINT = 'Reply to this message to refuse and say what to do instead.'

/** The mark a local chat app reads off a pending approval; none where the agent offers no plain refusal. */
export function forkRefuseMark(
  body: AgentJournalApprovalItem,
  readsReplies: boolean
): { forkRefuse?: ForkRefuseByReply } {
  return readsReplies && approvalDeclineOptionId(body) !== null
    ? { forkRefuse: body.declineFeedback ? 'withWords' : 'thenMessage' }
    : {}
}

/** The refusal's fields as Orca's own card would send them, or null when this item takes none. */
export function forkRefusalFields(
  item: AgentJournalRenderItem,
  words: string
): { optionId: string; feedback?: string } | null {
  const optionId = item.body.kind === 'approval' ? approvalDeclineOptionId(item.body) : null
  return item.body.kind === 'approval' && optionId !== null
    ? { optionId, ...(item.body.declineFeedback ? { feedback: words.trim() } : {}) }
    : null
}

/** The button's own rule: whoever may approve may refuse with words. */
export const forkMayRefuse = (
  bot: Parameters<typeof forkApprovalRefusal>[0],
  role: 'owner' | 'member' | null
): boolean => role !== null && forkApprovalRefusal(bot, role, true) === null

/** True when the reply needs nothing more; false sends it to the chat as any message. */
export async function forkRefuseByTyping<
  C extends { promptId: string; forkRefuse?: ForkRefuseByReply }
>(
  input: {
    cards: ConnectorPromptCards<C>
    seam: ExternalConversationSeam
    host: ExternalConversationHost
    key: ConversationKey
    deliveryId: string
    message: Pick<ConnectorMessage, 'text' | 'asker' | 'reply'>
    retire: (cards: readonly C[], why: PromptCardRetirement) => Promise<void>
    say: (notice: string) => Promise<unknown>
  },
  card: C
): Promise<boolean> {
  const { cards, seam, host, key, deliveryId, message } = input
  const { text, asker, reply } = message
  if (!text.trim() || text.length > APPROVAL_DECLINE_WORDS_MAX_LENGTH) {
    return false
  }
  const wordsGo = card.forkRefuse === 'withWords'
  // The message's own receipt is left for its delivery when the words still have to go.
  const receipt = wordsGo ? deliveryId : `refuse:${deliveryId}`
  const result = await seam.receipts.run(key, receipt, 'connector.send', [text], () =>
    seam.answer(host, key, card.promptId, { text, forkRefuses: true }, { deliveryId, asker, reply })
  )
  const refused = result.outcome === 'accepted'
  if (refused || (result.outcome === 'refused' && result.reason === 'prompt_not_pending')) {
    if (cards.drop(card)) {
      await input.retire([card], { kind: refused ? 'answered_here' : 'closed' })
    }
    return refused && wordsGo
  }
  await input.say("Couldn't confirm your refusal. Check the request in Orca.")
  return true
}
