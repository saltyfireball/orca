// Fork (BAD-1152, FORK.md "Ride-along notes"): text from others that rides ahead of the owner's
// words (an automation's result, the bot's own SOUL.md and memory files) is fenced, with each line
// that reads like Orca's own marked, so it never reads as Orca's lines or the owner's words.
import { fenceQuotedText } from '../quoted-text-fence'
import { quoteBotRoomFrameLookalikes } from './bot-room-frame-lookalikes'

/** `text` between Orca's markers, each Orca lookalike line marked "(quoted) ". */
export function forkFencedQuote(text: string): string {
  return fenceQuotedText(quoteBotRoomFrameLookalikes(text))
}

/** Orca's line naming an automation's result, then the result fenced. */
export function forkAutomationResultLine(label: string, result: string): string {
  return result
    ? `${label}, its output quoted between the markers below:\n${forkFencedQuote(result)}`
    : `${label}, with no output.`
}
