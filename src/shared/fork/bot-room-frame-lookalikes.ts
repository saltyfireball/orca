// Fork (BAD-1139, FORK.md "Bot rooms from the CLI"): lines in text Orca quotes into a room turn that
// read like Orca's own frame get a "(quoted) " mark. The mark is reversible: a line that already
// starts with it gets one more, so the run row can show a maker's prompt exactly as saved.

const LOOKALIKES = [
  'you are responding in the shared group',
  'you are answering in the shared group',
  '<quoted_room_history>',
  '</quoted_room_history>',
  'original human instruction',
  'room id:',
  "your owner's automation",
  'your own automation',
  "orca's built-in automation"
]

const MARK = '(quoted) '
// Blank space within a line; a line ending never counts, so each line is marked at most once.
const LEAD = '((?:[^\\S\\n\\r\\u2028\\u2029]|[\\u200b-\\u200d\\u2060\\ufeff])*)'
// A typographic apostrophe reads the same as a plain one.
const escape = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll("'", "['\\u2019]")
const FORGED = new RegExp(`^${LEAD}(?=${[...LOOKALIKES, MARK].map(escape).join('|')})`, 'gimu')
const MARKED = new RegExp(`^${LEAD}${escape(MARK)}`, 'gmu')

/** `text` with each line that reads like Orca's frame, or already carries the mark, marked. */
export function quoteBotRoomFrameLookalikes(text: string): string {
  return text.replace(FORGED, `$1${MARK}`)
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
  const sent = text.slice(span.start, span.start + span.length)
  return span.quoted ? unquoteBotRoomFrameLookalikes(sent) : sent
}
