// BAD-2034 (FORK.md "An item closes its card"): the owner's Done or Waiting from the Items panel shows
// what it did on the items' Linear cards; a card that was not moved or written on is a warning.
import { toast } from 'sonner'
import { itemCardLinesOf, itemCardLinesWarn } from '../../../../shared/fork/item-card'

/** Shows the answer's card lines, if any, and hands the answer on unchanged. */
export function forkShowItemCardLines<T>(answer: T): T {
  const lines = itemCardLinesOf(answer)
  if (lines.length > 0) {
    const text = lines.join('\n')
    if (itemCardLinesWarn(lines)) {
      toast.warning(text)
    } else {
      toast.info(text)
    }
  }
  return answer
}
