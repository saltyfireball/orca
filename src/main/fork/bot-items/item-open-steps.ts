// An open item's steps (BAD-747, FORK.md "Owner steps"): read from its newest `steps` event and the
// `step` marks written since. bot-items-reads.ts, at max-lines, adds them to the view rows in one
// call, and the owner's step marks check against them (BAD-1640).
import type SyncDatabase from '../../sqlite/sync-database'
import { botItemEventId } from '../../../shared/bots/items/bot-items'
import { botItemStepsOfRows, type BotItemStepsView } from '../../../shared/bots/bot-item-steps'
import { eventRecordOf } from '../../bots/items/bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from '../../bots/items/bot-items-schema'

export type ForkItemSteps = {
  /** Fork BAD-747: each open item's steps, folded from its newest `steps` event and the marks after it.
   *  Always set (BotItemsOwnerWrites overrides viewRows); optional in the type because upstream's
   *  showRows names the base class's rows. */
  steps?: Record<string, BotItemStepsView>
}

/** The newest steps event of each open item, with the marks written since: only open items show steps. */
export function forkOpenSteps(
  db: SyncDatabase,
  items: readonly BotItemRecord[]
): Record<string, { set: BotItemEventRecord; marks: BotItemEventRecord[] }> {
  const open = JSON.stringify(
    items.filter((item) => item.status !== 'done' && item.status !== 'canceled').map((i) => i.uid)
  )
  const out: Record<string, { set: BotItemEventRecord; marks: BotItemEventRecord[] }> = {}
  for (const row of db
    .prepare(
      `SELECT * FROM item_events WHERE id IN (
         SELECT MAX(id) FROM item_events
          WHERE kind = 'steps' AND item_uid IN (SELECT value FROM json_each(?)) GROUP BY item_uid)`
    )
    .all(open)) {
    const set = eventRecordOf(row)
    out[set.itemUid] = { set, marks: [] }
  }
  const withSteps = JSON.stringify(Object.keys(out))
  for (const row of db
    .prepare(
      `SELECT * FROM item_events WHERE kind = 'step' AND item_uid IN (SELECT value FROM json_each(?))
        ORDER BY id`
    )
    .all(withSteps)) {
    const mark = eventRecordOf(row)
    out[mark.itemUid]?.marks.push(mark)
  }
  return out
}

/** A shown item's `rows` with its steps view; an events-only read has none. */
export function forkWithShownSteps<S extends { rows: { items: readonly BotItemRecord[] } | null }>(
  db: SyncDatabase,
  shown: S
): Omit<S, 'rows'> & {
  rows: (NonNullable<S['rows']> & Required<ForkItemSteps>) | Extract<S['rows'], null>
} {
  const { rows } = shown
  // oxlint-disable typescript/consistent-type-assertions -- SAFETY: `rows` is S's own; only null is falsy
  return {
    ...shown,
    rows: rows ? forkWithItemSteps(db, rows as NonNullable<S['rows']>) : (rows as never)
  }
  // oxlint-enable typescript/consistent-type-assertions
}

/** `rows` with each open item's steps view. */
export function forkWithItemSteps<R extends { items: readonly BotItemRecord[] }>(
  db: SyncDatabase,
  rows: R
): R & Required<ForkItemSteps> {
  const steps: Record<string, BotItemStepsView> = {}
  for (const [uid, found] of Object.entries(forkOpenSteps(db, rows.items))) {
    const view = botItemStepsOfRows(found, botItemEventId)
    if (view) {
      steps[uid] = view
    }
  }
  return { ...rows, steps }
}
