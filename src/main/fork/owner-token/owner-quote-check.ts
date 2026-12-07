// BAD-1545 (FORK.md "Fleet view"): a hard-gate answer relayed for the owner takes the owner's own
// words, and the host reads them itself: the caller names the owner's message (a chat on this host
// and its row), and the message must be a person's message the owner typed (the desktop window, or a
// phone the owner marked as theirs, BAD-1150), in a bot's own chat, newer than the ask, with the
// answer's words in it. Anything else (another bot's mail, an automation turn, the bot's own text, an
// unmarked device, a chat on another computer) is refused and nothing is posted.
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import { relayBotName, type OwnerQuoteRef } from '../../../shared/fork/owner-relay'
import type { BotController } from '../../bots/bot-controller'
import { botOfSession } from '../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readChatJournalTail } from '../chat-journal-tail'
import { ownerTypist } from '../custom-acp-agents/custom-acp-turn-author'

export type OwnerQuote = OwnerQuoteRef & { words: string }

export class OwnerQuoteError extends Error {}

const ANSWER_ELSEWHERE =
  'Leave it for the owner to answer in the app or on the phone. Nothing was posted.'

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

function textOf(blocks: readonly NativeChatBlock[]): string {
  return blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
    .trim()
}

/** The owner's words `ref` names, checked; throws `OwnerQuoteError` with why it is not a quote. */
export async function readOwnerQuote(input: {
  bots: Pick<BotController, 'list'>
  ref: OwnerQuoteRef
  /** The relaying bot's name, as it signs the answer. */
  relayedBy?: string
  /** When the ask was made: the owner's message must be newer. */
  askedAt: number
  /** The answer's words, which must be in the owner's message. */
  text: string
}): Promise<OwnerQuote> {
  const { ref } = input
  const host = getStructuredAgentSessionHost()
  const chat = host?.deps?.store.getConversation(ref.session)
  if (!host || !chat) {
    throw new OwnerQuoteError(
      `No chat ${ref.session.slice(0, 120)} on this computer, so the owner's message could not be read here. ${ANSWER_ELSEWHERE}`
    )
  }
  const bot = botOfSession(input.bots, ref.session, host)
  if (!bot) {
    throw new OwnerQuoteError(
      `Chat ${ref.session.slice(0, 120)} is not a bot's own chat. ${ANSWER_ELSEWHERE}`
    )
  }
  if (
    input.relayedBy !== undefined &&
    relayBotName(input.relayedBy).toLowerCase() !== relayBotName(bot.name).toLowerCase()
  ) {
    throw new OwnerQuoteError(
      `Chat ${ref.session.slice(0, 120)} is ${relayBotName(bot.name)}'s, not the relaying bot's. ${ANSWER_ELSEWHERE}`
    )
  }
  const { items } = await readChatJournalTail(host, ref.session)
  const row = items.find((item) => item.itemId === ref.id)
  const body = row?.body
  if (!row || body?.kind !== 'message') {
    throw new OwnerQuoteError(
      `No message ${ref.id.slice(0, 120)} among the newest rows of that chat. ${ANSWER_ELSEWHERE}`
    )
  }
  if (body.role !== 'user' || body.from || !ownerTypist(body.typedBy)) {
    throw new OwnerQuoteError(
      `Message ${ref.id.slice(0, 120)} was not typed by the owner (only the owner's own messages in the app or on a phone they marked count). ${ANSWER_ELSEWHERE}`
    )
  }
  if (row.observedAt <= input.askedAt) {
    throw new OwnerQuoteError(
      `Message ${ref.id.slice(0, 120)} is older than the ask, so it does not answer it. ${ANSWER_ELSEWHERE}`
    )
  }
  const words = textOf(body.blocks)
  if (!squash(words).includes(squash(input.text))) {
    throw new OwnerQuoteError(
      `The answer's words are not in the owner's message ${ref.id.slice(0, 120)}; pass them unchanged. ${ANSWER_ELSEWHERE}`
    )
  }
  return { ...ref, words }
}
