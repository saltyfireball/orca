// The items on one Linear card (BAD-1111, FORK.md "An item closes its card"), read in the bots DB
// worker. A card link is a URL, written with or without Linear's title slug, so the key decides.
import { botItemLinearKeyOfUrl } from '../../../shared/bots/bot-item-link-names'
import type { BotItemStatus } from '../../../shared/bots/bot-items'
import { BotItemsOwner } from '../../bots/bot-items-owner'
import { statusOf } from '../../bots/bot-items-rows'

export type ForkItemOnCard = { uid: string; number: number; status: BotItemStatus }

export class ForkItemCardItems extends BotItemsOwner {
  /** Every item on this computer that links the card, any status. */
  forkItemsOnCard(key: string): ForkItemOnCard[] {
    const wanted = key.toUpperCase()
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.uid AS uid, i.number AS number, i.status AS status, l.ref AS ref
           FROM item_links l JOIN items i ON i.uid = l.item_uid
          WHERE l.kind = 'url' AND instr(upper(l.ref), ?) > 0`
      )
      .all(`/ISSUE/${wanted}`)
    const seen = new Map<string, ForkItemOnCard>()
    for (const row of rows) {
      if (botItemLinearKeyOfUrl(String(row.ref)) === wanted) {
        const uid = String(row.uid)
        seen.set(uid, { uid, number: Number(row.number), status: statusOf(row.status) })
      }
    }
    return [...seen.values()]
  }
}
