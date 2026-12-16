// Go ahead on a reversible ask (BAD-1873, FORK.md "A reversible question goes ahead"): `orca fleet
// defaults`, the asks this computer's bots had answered by default, for the owner to review.
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  FORK_ITEM_GO_AHEAD_LIST_METHOD,
  ITEM_GO_AHEAD_UNDO,
  type ItemGoAheadListResult
} from '../../shared/fork/item-go-ahead'

const MAX_DAYS = 365

export function formatFleetDefaults(result: ItemGoAheadListResult): string {
  const off = result.enabled
    ? []
    : ['Going ahead is off (forkItemGoAhead): no ask goes ahead until the owner turns it on.']
  if (result.taken.length === 0) {
    return [...off, 'No ask went ahead by default.'].join('\n')
  }
  const rows = result.taken.map((entry) => {
    const when = new Date(entry.at).toISOString().replace(/\.\d+Z$/, 'Z')
    const answer = entry.answer.replace(/\s*\n\s*/g, '; ')
    const replaced = entry.replacedBy ? `, replaced by the owner's answer ${entry.replacedBy}` : ''
    return `#${entry.number} ${entry.title} (${entry.status}): "${answer}" taken by default ${when} after ${entry.minutes} min${replaced} [${entry.eventId}]`
  })
  return [...off, ...rows, '', ITEM_GO_AHEAD_UNDO].join('\n')
}

export const FORK_FLEET_DEFAULTS_HANDLERS: Record<string, CommandHandler> = {
  'fleet defaults': async (ctx) => {
    const days = getOptionalPositiveIntegerFlag(ctx.flags, 'days')
    if (days !== undefined && days > MAX_DAYS) {
      throw new RuntimeClientError('invalid_argument', `--days is at most ${MAX_DAYS}.`)
    }
    const response = await ctx.client.call<ItemGoAheadListResult>(
      FORK_ITEM_GO_AHEAD_LIST_METHOD,
      days === undefined ? {} : { days }
    )
    printResult(response, ctx.json, formatFleetDefaults)
  }
}
