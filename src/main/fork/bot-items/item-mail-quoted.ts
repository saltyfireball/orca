// BAD-2301 (FORK.md "Other people's $name loads no skill in Codex"): item mail that is not all the owner's own
// writing, such as a teammate's comment, marks what it says as someone else's words.
import type { OrchestrationMailContent } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { parseBotItemMailOwnerSourced } from '#shared/bots/items/bot-item-owner'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'

/** The body field for a card of `mails`, each with where its content stands in the card's text. */
export function forkItemMailQuoted(
  mails: readonly {
    message: Pick<MessageRow, 'from_handle' | 'payload'>
    content: OrchestrationMailContent
  }[]
): Pick<AgentJournalMessageItem, 'quoted'> {
  const quoted = mails.flatMap(({ message, content }) =>
    message.from_handle === BOT_ITEM_MAIL_SENDER && !parseBotItemMailOwnerSourced(message.payload)
      ? [content.subject, content.body, content.payload].filter((range) => range !== undefined)
      : []
  )
  return quoted.length ? { quoted } : {}
}
