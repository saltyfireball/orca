// Fork BAD-2241: a tool call's input as its approval keeps it: whole up to the prompt limit. Past it the
// command goes first and is cut last, the detail stays JSON a card can read, and what is left out is counted.
import { forkCutCharacters } from '#shared/fork/approval-cut'
import {
  formatToolInput,
  truncateToolDetail
} from '#shared/native-chat/tools/native-chat-tool-summary'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  boundInlineText,
  JOURNAL_PROMPT_TEXT_LIMITS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'

const LIMIT = JOURNAL_PROMPT_TEXT_LIMITS.inlineHeadBytes
// The cut mark itself takes room.
const MARK_BYTES = 128

const size = (text: string): number => Buffer.byteLength(text, 'utf8')

/** A request's detail as its approval keeps it, and how many characters that leaves out. */
export type ForkShownDetail = { detail: string; missing: number }

export function forkShownText(text: string): ForkShownDetail {
  if (size(text) <= LIMIT) {
    return { detail: text, missing: 0 }
  }
  const detail = boundInlineText(text, { inlineHeadBytes: LIMIT - MARK_BYTES }).text
  return { detail, missing: forkCutCharacters(text, detail) }
}

export function forkWholeToolInput(input: unknown): ForkShownDetail {
  const whole = formatToolInput(input)
  if (size(whole) <= LIMIT) {
    return { detail: whole, missing: 0 }
  }
  if (!isPlainRecord(input) || typeof input.command !== 'string') {
    return forkShownText(whole)
  }
  const { command, ...others } = input
  const rest = JSON.stringify(others)
  const shownRest = truncateToolDetail(rest)
  const shown = shownRest === rest ? others : { otherArguments: shownRest }
  let room = LIMIT
  let shownCommand = command
  let detail = formatToolInput({ command, ...shown })
  // JSON writes a line break or a quote as two characters, so the room shrinks by what came out.
  while (size(detail) > LIMIT && room > 0) {
    room = Math.floor(room * Math.min(0.95, LIMIT / size(detail)))
    shownCommand = boundInlineText(command, { inlineHeadBytes: room }).text
    detail = formatToolInput({ command: shownCommand, ...shown })
  }
  return {
    detail,
    missing: forkCutCharacters(rest, shownRest) + forkCutCharacters(command, shownCommand)
  }
}
