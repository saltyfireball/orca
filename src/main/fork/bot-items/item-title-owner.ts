// BAD-2301 (FORK.md "Other people's $name loads no skill in Codex"): whether the owner wrote an item's title, so
// mail about the owner's own comment escapes a title anyone else wrote.
import type { BotItemRecord } from '../../bots/items/bot-items-schema'
import type SyncDatabase from '../../sqlite/sync-database'

/** The change field an owed mail gets when the item's history says the owner wrote today's title. A
 *  teammate, a bot, or a history that does not tell, gives none. */
export function forkOwnerTitle(
  db: SyncDatabase,
  item: Pick<BotItemRecord, 'uid' | 'title'>
): { ownerTitle?: true } {
  const last = db
    .prepare(
      `SELECT COALESCE(json_extract(data, '$.fields.title.to'), json_extract(data, '$.title')) AS title,
         json_extract(actor, '$.kind') = 'owner' AND json_type(actor, '$.person') IS NULL AS owners
       FROM item_events WHERE item_uid = ? AND (kind = 'made'
         OR (kind = 'edited' AND json_type(data, '$.fields.title') IS NOT NULL))
       ORDER BY id DESC LIMIT 1`
    )
    .get(item.uid)
  return last?.owners === 1 && last.title === item.title ? { ownerTitle: true } : {}
}

/** The payload field naming the items whose title the owner wrote. */
export function forkItemMailOwnerTitles(
  changes: readonly { item: Pick<BotItemRecord, 'uid'>; ownerTitle?: true }[]
): { forkOwnerTitles?: string[] } {
  const uids = new Set(changes.filter((change) => change.ownerTitle).map(({ item }) => item.uid))
  return uids.size > 0 ? { forkOwnerTitles: [...uids] } : {}
}
