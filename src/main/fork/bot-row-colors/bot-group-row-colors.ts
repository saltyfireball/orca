// Group row colors (BAD-1159, FORK.md "Bot and group row colors"): kept beside the group record in
// a fork table, so a membership edit, a rollback to a build without colors, or a stock write of the
// record never drops or rewrites it. A deleted group's color goes with it.
import type Database from '../../sqlite/sync-database'
import type { BotGroup } from '../../../shared/bots/bot-group'
import { normalizeForkBotRowColor } from '../../../shared/fork/bot-row-badges'

const ready = new WeakSet<Database>()

function ensureTable(db: Database): void {
  if (ready.has(db)) {
    return
  }
  db.exec(`CREATE TABLE IF NOT EXISTS fork_bot_group_row_colors (
      group_id TEXT PRIMARY KEY,
      color TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS fork_bot_group_row_colors_drop AFTER DELETE ON bot_groups
    BEGIN DELETE FROM fork_bot_group_row_colors WHERE group_id = OLD.id; END;`)
  ready.add(db)
}

/** Saves the group's color; null (or a value that is not a hex color) clears it. */
export function setForkBotGroupRowColor(db: Database, groupId: string, color: string | null): void {
  ensureTable(db)
  const hex = normalizeForkBotRowColor(color)
  if (hex) {
    db.prepare(
      'INSERT INTO fork_bot_group_row_colors(group_id, color) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET color = excluded.color'
    ).run(groupId, hex)
  } else {
    db.prepare('DELETE FROM fork_bot_group_row_colors WHERE group_id = ?').run(groupId)
  }
}

/** The groups as listed, each with its saved color and none other. */
export function withForkBotGroupRowColors(db: Database, groups: BotGroup[]): BotGroup[] {
  ensureTable(db)
  const colors = new Map(
    db
      .prepare('SELECT group_id, color FROM fork_bot_group_row_colors')
      .all()
      .map((row) => [String(row.group_id), normalizeForkBotRowColor(row.color)])
  )
  return groups.map(({ forkRowColor: _record, ...group }) => {
    const color = colors.get(group.id)
    return color ? { ...group, forkRowColor: color } : group
  })
}
