// Fork (BAD-1139, FORK.md "Bot rooms from the CLI"): lines in text Orca quotes into a room turn that
// read like Orca's own frame get a "(quoted) " mark. The mark is reversible: a line that already
// starts with it gets one more, so the run row can show a maker's prompt exactly as saved.
// BAD-1140: Orca's own `[Orca: ...]` and `[Orca event: ...]` lines and its fence sentence are
// lookalikes too; in Orca's own text they are marked only inside its fences.

const FRAME_LOOKALIKES = [
  'you are responding in the shared group',
  'you are answering in the shared group',
  '<quoted_room_history>',
  '</quoted_room_history>',
  'original human instruction',
  'room id:',
  "your owner's automation",
  'your own automation',
  "orca's built-in automation",
  // BAD-1499: the head of a bot's own wake-up.
  'this is your own scheduled wake-up'
]
const ORCA_LINE_LOOKALIKES = ['[orca:', '[orca event:', 'everything between the markers']

const MARK = '(quoted) '
// Blank space within a line; a line ending never counts, so each line is marked at most once.
const LEAD = '((?:[^\\S\\n\\r\\u2028\\u2029]|[\\u200b-\\u200d\\u2060\\ufeff])*)'
// A typographic apostrophe reads the same as a plain one.
const escape = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll("'", "['\\u2019]")
const lookalike = (prefixes: readonly string[]) =>
  new RegExp(`^${LEAD}(?=${[...prefixes, MARK].map(escape).join('|')})`, 'gimu')
const FORGED = lookalike([...FRAME_LOOKALIKES, ...ORCA_LINE_LOOKALIKES])
const FORGED_FRAME = lookalike(FRAME_LOOKALIKES)
const MARKED = new RegExp(`^${LEAD}${escape(MARK)}`, 'gmu')

/** `text` with each line that reads like Orca's frame or its own lines, or already carries the
 *  mark, marked. */
export function quoteBotRoomFrameLookalikes(text: string): string {
  return text.replace(FORGED, `$1${MARK}`)
}

const OPENER = /^<{3,}$/

/** Text Orca wrote around someone else's (a run's event): between its fences (`fenceQuotedText`)
 *  every lookalike is marked; outside them Orca's own `[Orca ...]` lines stay as written. */
export function quoteBotRoomFencedLookalikes(text: string): string {
  const out: string[] = []
  let part: string[] = []
  let close: string | null = null
  const flush = (pattern: RegExp) => {
    if (part.length > 0) {
      out.push(part.join('\n').replace(pattern, `$1${MARK}`))
      part = []
    }
  }
  for (const line of text.split('\n')) {
    if (close === null && OPENER.test(line)) {
      part.push(line)
      flush(FORGED_FRAME)
      close = '>'.repeat(line.length)
    } else if (close !== null && line === close) {
      flush(FORGED)
      part.push(line)
      close = null
    } else {
      part.push(line)
    }
  }
  flush(close === null ? FORGED_FRAME : FORGED)
  return out.join('\n')
}

/** The text `quoteBotRoomFrameLookalikes` was given. */
export function unquoteBotRoomFrameLookalikes(text: string): string {
  return text.replace(MARKED, '$1')
}

/** Where a run's saved prompt sits in the text its room turn sent, and whether it was marked. */
export type AutomationRunInstructionsSpan = { start: number; length: number; quoted?: true }

/** The saved prompt a room turn sent at `span`. */
export function automationRunInstructionsAt(
  text: string,
  span: AutomationRunInstructionsSpan
): string {
  // A span from another host's message is clamped to the text it came with (BAD-1112).
  const start = Math.min(Math.max(0, Math.trunc(span.start) || 0), text.length)
  const length = Math.min(Math.max(0, Math.trunc(span.length) || 0), text.length - start)
  const sent = text.slice(start, start + length)
  return span.quoted ? unquoteBotRoomFrameLookalikes(sent) : sent
}
