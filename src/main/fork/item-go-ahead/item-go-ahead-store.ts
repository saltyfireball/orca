// Go ahead on a reversible ask (BAD-1873, FORK.md "A reversible question goes ahead"), inside the items
// store so each pass runs as one call in the bots DB worker: no other write (the owner's answer from the
// panel, the phone, a Slack button or `orca fleet answer`) can land between its checks and its answer.
// An owner's event after the ask, or an open owner step, keeps the ask waiting; the answer is the
// owner's comment with a `fork-go-ahead:` request id, which marks it taken by default in the same
// transaction. The owner's later answer to that ask is taken as the answer, not refused as stale.
import { botItemAskOf } from '../../../shared/bots/items/bot-item-ask'
import { botItemEventId } from '../../../shared/bots/items/bot-items'
import { botItemStepsFromEvents } from '../../../shared/bots/bot-item-steps'
import {
  ITEM_GO_AHEAD_REQUEST_PREFIX,
  itemGoAheadAnswer,
  itemGoAheadMinutesOf,
  itemGoAheadRequestId,
  type ItemGoAheadTaken
} from '../../../shared/fork/item-go-ahead'
import type SyncDatabase from '../../sqlite/sync-database'
import type { BotItemsOwner } from '../../bots/items/bot-items-owner'
import type { BotItemsTables } from '../../bots/items/bot-items-tables'
import type { BotItemWriteOutcome } from '../../bots/items/bot-items-input'
import { eventRecordOf } from '../../bots/items/bot-items-rows'
import type { BotItemRecord } from '../../bots/items/bot-items-schema'
import { forkOpenSteps } from '../bot-items/item-open-steps'

const TAKEN_LIMIT = 200
const DAY_MS = 24 * 60 * 60 * 1000

type ItemRef = Pick<BotItemRecord, 'uid' | 'ownerBotId' | 'chatId'>

export class ForkGoAheadItems {
  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    private readonly tables: Pick<BotItemsTables, 'get'>,
    private readonly ownerWrites: Pick<BotItemsOwner, 'ownerComment' | 'ownerCommentByRequest'>
  ) {}

  /** Answers each reversible ask whose time ran out with its recommended answers; returns the items it
   *  answered. `now` is the caller's clock, so tests drive it. */
  forkGoAheadDue(now: number, defaultMinutes: number, botIds: readonly string[]): ItemRef[] {
    if (this.readOnly || botIds.length === 0) {
      return []
    }
    const rows = this.db
      .prepare(
        `SELECT i.uid AS uid, i.question_event AS ask FROM items i
          WHERE i.status = 'needs_you' AND i.question_event IS NOT NULL
            AND i.owner_bot_id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify(botIds))
    const answered: ItemRef[] = []
    for (const row of rows) {
      const uid = String(row.uid)
      const askId = Number(row.ask)
      const due = this.goAheadDue(uid, askId, now, defaultMinutes)
      if (!due) {
        continue
      }
      this.ownerComment(
        uid,
        due.text,
        { kind: 'owner' },
        [],
        now,
        itemGoAheadRequestId(askId, due.minutes),
        askId
      )
      const item = this.tables.get(uid)
      if (item) {
        answered.push({ uid, ownerBotId: item.ownerBotId, chatId: item.chatId })
      }
    }
    return answered
  }

  private goAheadDue(
    uid: string,
    askId: number,
    now: number,
    defaultMinutes: number
  ): { text: string; minutes: number } | null {
    const row = this.db.prepare('SELECT * FROM item_events WHERE id = ?').get(askId)
    const ask = row === undefined ? null : eventRecordOf(row)
    if (!ask || ask.itemUid !== uid || ask.actor.kind !== 'bot') {
      return null
    }
    const asked = botItemAskOf(ask.data)
    const minutes = asked?.goAheadMinutes ?? defaultMinutes
    if (now < ask.createdAt + minutes * 60_000) {
      return null
    }
    const answer = itemGoAheadAnswer(asked, ask.data)
    if (!('text' in answer)) {
      return null
    }
    // Anything the owner did since the ask (an answer, a comment, a snooze, a step) means they are on it.
    const ownerSince = this.db
      .prepare(
        `SELECT 1 FROM item_events WHERE item_uid = ? AND id > ?
          AND json_extract(actor, '$.kind') = 'owner' LIMIT 1`
      )
      .get(uid, askId)
    if (ownerSince !== undefined) {
      return null
    }
    const item = this.tables.get(uid)
    const steps = item ? forkOpenSteps(this.db, [item])[uid] : undefined
    const view = steps
      ? botItemStepsFromEvents(steps.set, steps.marks, botItemEventId(steps.set.id))
      : null
    if (view?.steps.some((step) => step.state !== 'done')) {
      return null
    }
    return { text: answer.text, minutes }
  }

  /** The asks answered by default in the last `days` days on `botIds`' items, newest first. */
  forkGoAheadTaken(botIds: readonly string[], now: number, days = 30): ItemGoAheadTaken[] {
    if (botIds.length === 0) {
      return []
    }
    const rows = this.db
      .prepare(
        `SELECT e.* FROM item_events e JOIN items i ON i.uid = e.item_uid
          WHERE e.kind = 'commented' AND e.created_at >= ?
            AND json_extract(e.data, '$.requestId') LIKE '${ITEM_GO_AHEAD_REQUEST_PREFIX}%'
            AND i.owner_bot_id IN (SELECT value FROM json_each(?))
          ORDER BY e.id DESC LIMIT ${TAKEN_LIMIT}`
      )
      .all(now - days * DAY_MS, JSON.stringify(botIds))
    return rows.flatMap((row) => {
      const event = eventRecordOf(row)
      const item = this.tables.get(event.itemUid)
      const minutes = itemGoAheadMinutesOf(event.data)
      if (!item || minutes === null) {
        return []
      }
      const id = botItemEventId(event.id)
      const replaced = this.db
        .prepare(
          `SELECT id FROM item_events WHERE item_uid = ? AND id > ? AND kind = 'commented'
            AND json_extract(data, '$.forkReplacesDefault') = ? ORDER BY id LIMIT 1`
        )
        .get(event.itemUid, event.id, id)
      return [
        {
          uid: item.uid,
          number: item.number,
          ownerBotId: item.ownerBotId,
          title: item.title,
          status: item.status,
          eventId: id,
          at: event.createdAt,
          minutes,
          answer: typeof event.data.text === 'string' ? event.data.text : '',
          replacedBy: replaced === undefined ? null : botItemEventId(Number(replaced.id))
        }
      ]
    })
  }

  /** The owner's answer to an ask Orca answered by default: kept as the answer that replaces it, where
   *  upstream would refuse it because the ask is no longer waiting. Every other comment is upstream's.
   *  BAD-1962: only the question and plain flag are rewritten; the rest (skills, skipped lines, the
   *  Slack answer guard, keepWaiting and anything upstream adds) go to upstream as given. */
  ownerComment(...args: Parameters<BotItemsOwner['ownerComment']>): BotItemWriteOutcome {
    const [uid, text, actor, images, now, requestId, questionEventId, plain, ...rest] = args
    const replaced =
      questionEventId === undefined || plain === true || isGoAheadRequest(requestId)
        ? null
        : this.defaultAnswerOf(uid, questionEventId)
    if (replaced === null) {
      return this.ownerWrites.ownerComment(...args)
    }
    const made =
      requestId === undefined ? null : this.ownerWrites.ownerCommentByRequest(uid, requestId)
    if (made !== null) {
      return { uid, eventId: made }
    }
    const outcome = this.ownerWrites.ownerComment(
      uid,
      text,
      actor,
      images,
      now,
      requestId,
      undefined,
      false,
      ...rest
    )
    if (outcome.eventId !== null) {
      this.db
        .prepare(
          `UPDATE item_events SET data = json_set(data, '$.forkReplacesDefault', ?) WHERE id = ?`
        )
        .run(botItemEventId(replaced), outcome.eventId)
    }
    return outcome
  }

  /** The default answer to `askId` when the item still stands on it: open, not asking again, and no
   *  answer of the owner's since. */
  private defaultAnswerOf(uid: string, askId: number): number | null {
    const item = this.tables.get(uid)
    if (
      !item ||
      item.status === 'needs_you' ||
      item.status === 'done' ||
      item.status === 'canceled'
    ) {
      return null
    }
    const row = this.db
      .prepare(
        `SELECT id FROM item_events WHERE item_uid = ? AND kind = 'commented'
          AND json_extract(data, '$.answers') = ?
          AND json_extract(data, '$.requestId') LIKE '${ITEM_GO_AHEAD_REQUEST_PREFIX}%'
          ORDER BY id DESC LIMIT 1`
      )
      .get(uid, botItemEventId(askId))
    if (row === undefined) {
      return null
    }
    const defaultId = Number(row.id)
    // A newer question from the agent: the owner's answer belongs to that one, so upstream refuses it.
    const askedSince = this.db
      .prepare(
        `SELECT 1 FROM item_events WHERE item_uid = ? AND id > ? AND kind = 'commented'
          AND json_extract(actor, '$.kind') = 'bot' AND json_extract(data, '$.ask') IS NOT NULL LIMIT 1`
      )
      .get(uid, defaultId)
    return askedSince === undefined ? defaultId : null
  }
}

function isGoAheadRequest(requestId: string | undefined): boolean {
  return requestId?.startsWith(ITEM_GO_AHEAD_REQUEST_PREFIX) === true
}
