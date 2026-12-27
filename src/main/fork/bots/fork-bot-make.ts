// The fork's two hooks in the bot controller's makeBot, kept out of upstream's file so it stays under its
// line limit (BAD-834, FORK.md "Bot starting rules" and "Launch defaults").
import { proposalSoul } from '../../../shared/bots/create/bot-proposal'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import { forkBotStartingSoul } from '../../../shared/fork/bot-starting-rules'
import { withForkBotDefaultLaunch } from '../../../shared/fork/launch-defaults/launch-defaults-bot'

// bot-controller.ts (at max-lines) takes upstream's newBotRecord through this import with forkBotInput.
export { newBotRecord } from '../../bots/create/bot-new-record'

/** A new bot's create params with the "bot" launch default filled in when it brings no launch. */
export function forkBotInput(
  input: BotCreateParams,
  name: string,
  deps: { getStore: () => { getSettings: () => unknown } | null }
) {
  return withForkBotDefaultLaunch({ ...input, name }, deps.getStore()?.getSettings())
}

/** The SOUL.md a seeded bot starts with, with the owner's starting rules in place of the read-only block. */
export function forkSeedSoul(name: string, seed: BotCreateParams['seed'], settings: unknown) {
  return seed ? forkBotStartingSoul(proposalSoul(name, seed), settings) : undefined
}
