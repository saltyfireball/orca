// BAD-2294 (FORK.md "A slash command in other people's words starts nothing in an Antigravity chat"): agy runs a
// `/name` anywhere in a prompt. These spans join the message's `quoted` ones as its prompt is built. Found
// in the text, since the window and the phone send Resolve comments and Fix checks as the person's own
// message; not stored as `quoted`, so every other agent's text stays as it is.
import { orchestrationMailNotice } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { mergeQuotedSpans } from '../bot-rooms/bot-room-quoted-spans'

type Span = readonly [number, number]

const OUTSIDE = [
  // The babysitter, the nudges and a webhook: every `<` inside is escaped, so the first close is Orca's.
  /<(ci-report|review-comments|webhook-payload)\b[^>\n]*trust="untrusted">[\s\S]*?(?:\n<\/\1>|(?![\s\S]))/g,
  // Resolve comments and Fix checks: indented JSON, so only its own end stands at the start of a line.
  /^(?:Selected comment data JSON|Broken check data|[PM]R data):\n[[{]\n[\s\S]*?(?:\n[\]}]$|(?![\s\S]))/gm,
  /^- Review title: .*$/gm
]

const SUBJECT = 'Subject: '

/** The words of the agents a card of mail is from, where they stand in `words`; the owner's own writes stay. */
function mailSpans(words: string, from: AgentJournalMessageItem['from']): Span[] {
  return (orchestrationMailNotice(from)?.messages ?? []).flatMap(({ content, ownerSourced }) => {
    const at = content?.subject[0] ?? 0
    // Behind context whose length is unknown the ranges name other words.
    return !content || ownerSourced || words.slice(at - SUBJECT.length, at) !== SUBJECT
      ? []
      : [content.subject, content.body, content.payload].filter((range) => range !== undefined)
  })
}

/** `body` with other people's words in the prompts Orca writes marked too. */
export function withForkOutsideWords(
  body: AgentJournalMessageItem,
  context: AgentSessionPrependedContext | undefined
): AgentJournalMessageItem {
  const lead = context && 'blocks' in context ? context.blocks : 0
  const words = messageWords({ blocks: body.blocks.slice(lead) }).slice(
    context && 'textChars' in context ? context.textChars : 0
  )
  const found = [
    ...OUTSIDE.flatMap((pattern) =>
      [...words.matchAll(pattern)].map(({ 0: text, index }): Span => [index, index + text.length])
    ),
    ...mailSpans(words, body.from)
  ]
  return found.length
    ? { ...body, quoted: mergeQuotedSpans([...(body.quoted ?? []), ...found]) }
    : body
}
