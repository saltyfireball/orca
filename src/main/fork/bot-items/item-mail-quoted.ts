// BAD-2301 (FORK.md "Other people's $name loads no skill in Codex"): item mail that is not all the owner's own
// writing, such as a teammate's comment, marks what it says as someone else's words. The owner's own mail
// marks only the item titles the owner did not write.
import { z } from 'zod'
import type { OrchestrationMailContent } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { parseBotItemMailOwnerSourced } from '#shared/bots/items/bot-item-owner'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'

type Span = readonly [number, number]
type Mail = Pick<MessageRow, 'from_handle' | 'subject' | 'body' | 'payload'>

const TitledPayload = lazyZodSchema(() =>
  z.object({
    botItems: z.array(z.object({ uid: z.string(), number: z.number(), eventId: z.string() })),
    forkOwnerTitles: z.array(z.string()).optional()
  })
)

/** Where the titles stand that the owner did not write, in the places `botItemChangeMail` puts them:
 *  the end of the subject, the first line, and the line of each change. Never looked for in a comment. */
function titleSpans({ subject, body, payload }: Mail): { subject: Span[]; body: Span[] } {
  const spans: { subject: Span[]; body: Span[] } = { subject: [], body: [] }
  const parsed = TitledPayload.safeParse(JSON.parse(payload ?? 'null'))
  if (!parsed.success) {
    return spans
  }
  const { botItems, forkOwnerTitles = [] } = parsed.data
  const theirs = botItems.filter(({ uid }) => !forkOwnerTitles.includes(uid))
  const heading = body.split('\n', 1)[0]!
  // Mail about one item names it in its first line, which gives the exact title.
  const only = new Set(botItems.map(({ uid }) => uid)).size === 1 ? theirs[0] : undefined
  const lead = only ? `item ${only.number} "` : ''
  const at = only ? heading.indexOf(` changed ${lead}`) : -1
  const title =
    at !== -1 && heading.endsWith('":')
      ? heading.slice(at + ' changed '.length + lead.length, -2)
      : undefined
  if (title !== undefined) {
    spans.body.push([heading.length - 2 - title.length, heading.length - 2])
    if (subject.endsWith(`(${lead}${title}")`)) {
      spans.subject.push([subject.length - 2 - title.length, subject.length - 2])
    }
  }
  let from = heading.length
  for (const { number, eventId } of theirs) {
    const start = `\n- item ${number} "`
    const event = `(event ${eventId})`
    for (let line = body.indexOf(start, from); line !== -1; line = body.indexOf(start, line + 1)) {
      const newline = body.indexOf('\n', line + 1)
      const end = newline === -1 ? body.length : newline
      const text = body.slice(line + start.length, end)
      if (text.includes(event)) {
        const length =
          title !== undefined && text.startsWith(`${title}": `)
            ? title.length
            : text.lastIndexOf('": ', text.lastIndexOf(event))
        if (length > 0) {
          spans.body.push([line + start.length, line + start.length + length])
        }
        from = end
        break
      }
    }
  }
  return spans
}

function quotedOf(message: Mail, content: OrchestrationMailContent): Span[] {
  if (message.from_handle !== BOT_ITEM_MAIL_SENDER) {
    return []
  }
  const whole = [content.subject, content.body, content.payload].filter(
    (range) => range !== undefined
  )
  if (!parseBotItemMailOwnerSourced(message.payload)) {
    return whole
  }
  const titles = titleSpans(message)
  const shifted = (spans: readonly Span[], by: number) =>
    spans.map(([start, end]): Span => [start + by, end + by])
  return [
    ...shifted(titles.subject, content.subject[0]),
    ...(content.body ? shifted(titles.body, content.body[0]) : [])
  ]
}

/** The body field for a card of `mails`, each with where its content stands in the card's text. */
export function forkItemMailQuoted(
  mails: readonly { message: Mail; content: OrchestrationMailContent }[]
): Pick<AgentJournalMessageItem, 'quoted'> {
  const quoted = mails.flatMap(({ message, content }) => quotedOf(message, content))
  return quoted.length ? { quoted } : {}
}
