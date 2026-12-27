// The items on one Linear card (BAD-1111, FORK.md "An item closes its card"), read in the bots DB
// worker. BAD-2035: a link is the item's card only when it was linked as its work (`item link KEY`,
// `item add --link KEY`, `worker-start --item --card`); `fork_item_cards` marks those links, so a URL
// linked for reference or the issue a mention started from is never moved. A card is its
// organization and key, so the same key in two Linear workspaces is two cards.
import type { BotItemStatus } from '../../../shared/bots/items/bot-items'
import { itemCardUrl } from '../../../shared/fork/item-card'
import type SyncDatabase from '../../sqlite/sync-database'
import { statusOf } from '../../bots/items/bot-items-rows'

export type ForkItemOnCard = { uid: string; number: number; status: BotItemStatus }

// A mark goes with its link: unlinking the URL, or deleting the item, drops it.
const DDL = `CREATE TABLE IF NOT EXISTS fork_item_cards (
  item_uid TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (item_uid, url)) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS fork_item_cards_unlinked AFTER DELETE ON item_links
  WHEN OLD.kind = 'url'
  BEGIN DELETE FROM fork_item_cards WHERE item_uid = OLD.item_uid AND url = OLD.ref; END;`

/** One card's own form, for comparing: `https://linear.app/<org>/issue/<KEY>`, org lower-cased. */
function cardOf(url: string): string | null {
  const card = itemCardUrl(url)
  if (!card) {
    return null
  }
  const { origin, pathname } = new URL(card)
  const [, org, , key] = pathname.split('/')
  return `${origin}/${org?.toLowerCase()}/issue/${key}`
}

export class ForkItemCardItems {
  private forkCardsReady = false

  constructor(
    private readonly db: SyncDatabase,
    private readonly canMutateSchema: boolean
  ) {}

  /** Whether the marks table is there; made on first use by a store that may change the file. */
  private forkCardsTable(): boolean {
    if (!this.forkCardsReady) {
      if (this.canMutateSchema) {
        this.db.exec(DDL)
        this.forkCardsReady = true
      } else {
        this.forkCardsReady =
          this.db
            .prepare(
              `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fork_item_cards'`
            )
            .get() !== undefined
      }
    }
    return this.forkCardsReady
  }

  /** Marks these of the item's URL links as its work cards; a URL it does not link is skipped. */
  forkMarkItemCards(uid: string, urls: readonly string[]): void {
    if (urls.length === 0 || !this.forkCardsTable()) {
      return
    }
    const mark = this.db.prepare(
      `INSERT OR IGNORE INTO fork_item_cards (item_uid, url)
       SELECT item_uid, ref FROM item_links WHERE item_uid = ? AND kind = 'url' AND ref = ?`
    )
    for (const url of urls) {
      mark.run(uid, url)
    }
  }

  /** Each item's work cards, as linked, each card once; an item with none is left out. */
  forkItemCards(uids: readonly string[]): Record<string, string[]> {
    if (!this.forkCardsTable()) {
      return {}
    }
    const cards: Record<string, string[]> = {}
    for (const uid of uids) {
      const urls = this.forkCardsOfItem(uid)
      if (urls.length > 0) {
        cards[uid] = urls
      }
    }
    return cards
  }

  private forkCardsOfItem(uid: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT c.url AS url FROM fork_item_cards c
           JOIN item_links l ON l.item_uid = c.item_uid AND l.kind = 'url' AND l.ref = c.url
          WHERE c.item_uid = ? ORDER BY l.added_event`
      )
      .all(uid)
    const seen = new Map<string, string>()
    for (const row of rows) {
      const url = String(row.url)
      const card = cardOf(url)
      if (card && !seen.has(card)) {
        seen.set(card, url)
      }
    }
    return [...seen.values()]
  }

  /** Every item on this computer that has the card as its work, any status. */
  forkItemsOnCard(url: string): ForkItemOnCard[] {
    const wanted = cardOf(url)
    if (!wanted || !this.forkCardsTable()) {
      return []
    }
    const key = wanted.slice(wanted.lastIndexOf('/'))
    const rows = this.db
      .prepare(
        `SELECT DISTINCT i.uid AS uid, i.number AS number, i.status AS status, c.url AS url
           FROM fork_item_cards c
           JOIN item_links l ON l.item_uid = c.item_uid AND l.kind = 'url' AND l.ref = c.url
           JOIN items i ON i.uid = c.item_uid
          WHERE instr(upper(c.url), ?) > 0`
      )
      .all(`/ISSUE${key.toUpperCase()}`)
    const seen = new Map<string, ForkItemOnCard>()
    for (const row of rows) {
      if (cardOf(String(row.url)) === wanted) {
        const uid = String(row.uid)
        seen.set(uid, { uid, number: Number(row.number), status: statusOf(row.status) })
      }
    }
    return [...seen.values()]
  }
}
