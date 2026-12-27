// Fleet view (BAD-1503, FORK.md): the hard gates an item's open ask touches, read from the item's own
// title and question event, never from what the answering tool says about it.
import { botItemQuestionShape } from '../../../shared/bots/items/bot-item-ask'
import { parseBotItemEventId } from '../../../shared/bots/items/bot-items'
import { ownerHardGates, type OwnerHardGate } from '../../../shared/fork/owner-relay'
import type { BotItemsRemote } from '../../bots/items/bot-items-ops'
import type { BotItemRecord } from '../../bots/items/bot-items-schema'

/** BAD-1545: when the ask was made: its question event's time, else the item's last change. */
export async function itemAskedAt(
  store: Pick<BotItemsRemote, 'events'>,
  item: BotItemRecord,
  questionId?: string
): Promise<number> {
  const eventId = questionId !== undefined ? parseBotItemEventId(questionId) : item.questionEvent
  const [event] =
    eventId !== null && eventId > 0 ? await store.events(item.uid, eventId - 1, 1) : []
  return event?.id === eventId ? event.createdAt : item.updatedAt
}

/** The gates of the ask an answer would answer: `questionId`'s event, else the item's open question. */
export async function itemAskHardGates(
  store: Pick<BotItemsRemote, 'events'>,
  item: BotItemRecord,
  questionId?: string
): Promise<OwnerHardGate[]> {
  const eventId = questionId !== undefined ? parseBotItemEventId(questionId) : item.questionEvent
  const [event] =
    eventId !== null && eventId > 0 ? await store.events(item.uid, eventId - 1, 1) : []
  const shape = event?.id === eventId ? botItemQuestionShape(event.data) : null
  return ownerHardGates([
    item.title,
    item.description,
    shape?.body,
    ...(shape?.decisions.flatMap((decision) => [
      decision.question,
      ...decision.replies.flatMap((reply) => [reply.label, reply.detail])
    ]) ?? [])
  ])
}
