// Fork hooks for bot-items.ts, the bot items wire shape. That upstream file sits at max-lines, so the
// fork's fields join its types as intersections and its event kinds join the list in one wrap
// (BAD-1640).
import type { BotChatPerson as UpstreamBotChatPerson } from '../bots/chat-tree/bot-chat-tree'
import type { BotItemStepsView } from '../bots/bot-item-steps'
import type { BotItemDescriptionFields } from '../bots/items/bot-item-description-snippet'
import type { ForkBotItemServerWorker } from './bot-server-worker'

/** bot-items.ts (at max-lines) takes upstream's BotChatPerson through this import. BAD-2262: `share` is
 *  the bot whose share a teammate acted through; absent for a paired account and on older events. */
export type BotChatPerson = UpstreamBotChatPerson & { share?: string }

/** BAD-642: a paired server runs the linked worker as its own; absent for every other worker. */
export type ForkBotItemDispatchFields = { server?: ForkBotItemServerWorker }

/** BAD-747: the steps the owner is asked to do, while the item is open; absent from hosts before. */
export type ForkBotItemFields = { steps?: BotItemStepsView | null }

/** BotItem's base: the fork's fields and upstream's description fields (v1.4.317), one
 *  intersection so bot-items.ts keeps its line limit. */
export type ForkBotItemBase = ForkBotItemFields & BotItemDescriptionFields

/** BAD-747: an agent's owner steps, and the owner's marks on them. */
const STEP_KINDS = ['steps', 'step', 'steps_done'] as const

export function withForkStepKinds<const T extends readonly string[]>(
  kinds: T
): readonly [...T, ...typeof STEP_KINDS] {
  return [...kinds, ...STEP_KINDS]
}
