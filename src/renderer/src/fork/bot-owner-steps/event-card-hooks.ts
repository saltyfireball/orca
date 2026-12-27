// Fork hooks for BotItemEventCard.tsx (owner steps, BAD-747). That upstream file sits at the
// 400-line limit, so the step events' sentence is one component there (BAD-1640), and its item
// type import and four of its one-line imports come through here with it.
import type { BotItem } from '../../../../shared/bots/items/bot-items'

export { ForkStepEventText } from './StepEventText'
export { botItemStatusName } from '../../components/bots/items/status/bot-item-status-name'
export { BotItemLinkedRefs } from '../../components/bots/items/activity/BotItemLinkedRefs'
export {
  ItemWaitEndedLine,
  ItemWaitSetLine
} from '../../components/bots/items/activity/ItemWaitLines'
export { formatBotItemSnoozeTime } from '../../components/bots/items/status/bot-item-snooze-time'
export {
  botItemActorName,
  showsBotItemSenderHeader
} from '../../../../shared/bots/items/bot-item-actor-name'
export {
  BOT_ITEM_STATUSES,
  type BotItem,
  type BotItemEvent
} from '../../../../shared/bots/items/bot-items'

/** EventBody's fork prop: which steps set is the item's current one. */
export type ForkEventBodyProps = { item: BotItem }
