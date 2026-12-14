// Fork hooks for BotItemEventCard.tsx (owner steps, BAD-747). That upstream file sits at the
// 400-line limit, so the step events' sentence is one component there (BAD-1640), and its item
// type import and four of its one-line imports come through here with it.
import type { BotItem } from '../../../../shared/bots/bot-items'

export { ForkStepEventText } from './StepEventText'
export { botItemStatusName } from '../../components/bots/items/bot-item-status-name'
export { BotItemLinkedRefs } from '../../components/bots/items/BotItemLinkedRefs'
export { ItemWaitEndedLine, ItemWaitSetLine } from '../../components/bots/items/ItemWaitLines'
export { formatBotItemSnoozeTime } from '../../components/bots/items/bot-item-snooze-time'
export {
  botItemActorName,
  showsBotItemSenderHeader
} from '../../../../shared/bots/bot-item-actor-name'
export {
  BOT_ITEM_STATUSES,
  type BotItem,
  type BotItemEvent
} from '../../../../shared/bots/bot-items'

/** EventBody's fork prop: which steps set is the item's current one. */
export type ForkEventBodyProps = { item: BotItem }
