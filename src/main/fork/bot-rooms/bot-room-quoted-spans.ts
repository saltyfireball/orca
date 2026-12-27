// Fork (v1.4.309 merge, FORK.md "Merge notes: upstream v1.4.309"): the quoted spans of a room turn
// in the fork's layout. Upstream marks the room's history and others' words as quoted
// (`AgentJournalMessageItem.quoted`), so an agent never runs a `/name` it finds there. The fork
// lays a room turn out differently (BAD-1139 run prompts after Orca's frame, BAD-1140 fenced posts),
// so the spans are found here: the history, and the post wherever the fork fences it.
import type { BotGroupMessage } from '../../../shared/bots/groups/bot-group'
import type { AutomationRunMessage } from '../../../shared/automations/automation-run-message'
import type { BotRoomRunInstructions } from './bot-room-run-instructions'
import { ownerTyped } from './bot-room-post-fence'

type Span = readonly [number, number]

/** Spans sorted and merged where they meet or overlap, as the journal reads them. */
export function mergeQuotedSpans(spans: readonly Span[]): [number, number][] {
  const sorted = spans.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const [start, end] of sorted) {
    const last = merged.at(-1)
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end)
    } else {
      merged.push([start, end])
    }
  }
  return merged
}

/** Where a run's text stops being its owner's prompt: after the prompt, or at it when the prompt is
 *  someone else's words (the span is quoted). Upstream's run text has the prompt at its head. */
export function runQuoteStart(run: AutomationRunMessage): number {
  const span = run.forkInstructionsSpan
  if (!span) {
    return run.instructionsLength
  }
  return Math.max(0, Math.trunc(span.start) || 0) + (span.quoted ? 0 : Math.max(0, span.length))
}

/** The quoted spans of a room turn's `text`: `context` right after `roomHead`, then from
 *  `instructionStart` the post the turn serves (its run's event text, or the whole post when the
 *  fork fences it). */
export function roomTurnQuotedSpans(args: {
  text: string
  roomHead: string
  context: string
  instructionStart: number
  original: BotGroupMessage
  runText: BotRoomRunInstructions | undefined
}): [number, number][] {
  const { text, roomHead, context, instructionStart, original, runText } = args
  const spans: Span[] = [[roomHead.length, roomHead.length + context.length]]
  if (runText) {
    const span = runText.span
    spans.push([instructionStart + span.start + (span.quoted ? 0 : span.length), text.length])
  } else if (original.text && !ownerTyped(original)) {
    spans.push([instructionStart, text.length])
  }
  return mergeQuotedSpans(spans)
}
