// BAD-2034 (FORK.md "An item closes its card"): the owner's Done or Waiting from the phone says what it
// did on the items' Linear cards, after the toast's own words.
import { itemCardLinesOf } from '../../../../src/shared/fork/item-card'

/** The move's toast text, then one line a card the host answered with. */
export function forkWithItemCardLines(text: string, answer: unknown): string {
  const lines = itemCardLinesOf(answer)
  return lines.length > 0 ? [text, ...lines].join('\n') : text
}
