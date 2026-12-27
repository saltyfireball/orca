// Group row colors (BAD-1159, FORK.md "Bot and group row colors"): kept beside the group record in
// a fork table, so a membership edit, a rollback to a build without colors, or a stock write of the
// record never drops or rewrites it. A deleted group's color goes with it (a trigger on the table).
// The table lives in memory and is written through the fork tables queue (BAD-1645).
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import { normalizeForkBotRowColor } from '../../../shared/fork/bot-row-badges'
import { ForkKeyedTable, loadedRows } from '../fork-tables/fork-keyed-table'
import { forkTableWrite } from '../fork-tables/fork-tables-client'

const colors = new ForkKeyedTable<string>('rowColors.load', (rows) =>
  loadedRows(rows).flatMap((row) => {
    const hex = normalizeForkBotRowColor(row.color)
    return hex ? [[String(row.group_id), hex] as const] : []
  })
)

/** Saves the group's color; null (or a value that is not a hex color) clears it. */
export function setForkBotGroupRowColor(groupId: string, color: string | null): void {
  const hex = normalizeForkBotRowColor(color)
  if (hex) {
    colors.set(groupId, hex)
  } else {
    colors.delete(groupId)
  }
  void forkTableWrite('rowColors.set', [groupId, hex])
}

/** The groups as listed, each with its saved color and none other. */
export function withForkBotGroupRowColors(groups: BotGroup[]): BotGroup[] {
  return groups.map(({ forkRowColor: _record, ...group }) => {
    const color = colors.get(group.id)
    return color ? { ...group, forkRowColor: color } : group
  })
}
