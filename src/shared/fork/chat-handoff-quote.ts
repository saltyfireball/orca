// BAD-2156 (FORK.md, Chat handoff): the parts of a handed-over history that are not the owner's
// words. Each of their lines starts with "> ", so none can pass for an entry, a heading or a request.
import { forkInertMentions } from './inert-mentions'

const QUOTE = '> '
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/

export function quoteChatHandoffText(text: string): string {
  return forkInertMentions(text)
    .split(/[\n\u2028\u2029]/)
    .map((line) => `${QUOTE}${line}`)
    .join('\n')
}

/** The line that closes a code fence `text` leaves open, or null. */
function closingFence(text: string): string | null {
  let open: string | null = null
  for (const line of text.split('\n')) {
    const found = FENCE.exec(line)
    if (!found) {
      continue
    }
    const [, marks, rest] = found
    if (open === null) {
      // A backtick after the marks makes it inline code, not a fence.
      open = marks[0] === '`' && rest.includes('`') ? null : marks
    } else if (marks[0] === open[0] && marks.length >= open.length && !rest.trim()) {
      open = null
    }
  }
  return open
}

/** What to add after a cut `text` so its code fence does not run on over what follows. */
export function chatHandoffFenceEnd(text: string, quoted: boolean): string {
  const plain = quoted ? text.replace(/^> ?/gm, '') : text
  const fence = closingFence(plain)
  return fence === null ? '' : `\n${quoted ? QUOTE : ''}${fence}`
}
