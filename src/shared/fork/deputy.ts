// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): one bot the owner names in Settings
// may manage every automation and create bots for them, on this host and through it on its paired
// servers. The host checks the grant against the bot of the session it verified, never a token the
// bot holds. Everything done under it is recorded as done by that bot for the owner.
import * as z from 'zod'
import { BOT_AGENTS } from '../bot-types'
import { BotProposalSeedSchema } from '../bots/create/bot-proposal'
import {
  HANDED_WORKSPACES_MAX,
  HandedWorkspaceSchema
} from '../bots/workspaces/bot-made-for-workspaces'
import { NewBotNameSchema } from '../bots/core/bot-record-schemas'

export {
  FORK_DEPUTY_ACT_METHOD,
  FORK_DEPUTY_LOG_METHOD,
  FORK_DEPUTY_STATUS_METHOD
} from './deputy-methods'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** The owner's grant, set only in the desktop app's Settings; null or absent is off. */
export type ForkDeputyGrant = {
  /** The one bot that is the deputy, by id, so a rename keeps it and another bot's name never matches. */
  botId: string
  /** Its name when granted, shown if the bot is gone. */
  botName: string
  /** The owner's name as records show it ("BOT for NAME"); absent reads "BOT for you". */
  ownerName?: string
  grantedAt: number
}

export type ForkDeputySettings = {
  /** Fork (BAD-1505): the one bot that may manage every automation and create bots for you, here and on paired servers; unset is none. Set only in the Settings screen; an agent cannot change it. */
  forkDeputyGrant?: ForkDeputyGrant | null
}

export function readForkDeputyGrant(settings: unknown): ForkDeputyGrant | null {
  if (typeof settings !== 'object' || settings === null || !('forkDeputyGrant' in settings)) {
    return null
  }
  const grant: unknown = settings.forkDeputyGrant
  const parsed = ForkDeputyGrantSchema.safeParse(grant)
  return parsed.success ? parsed.data : null
}

const ForkDeputyGrantSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).max(200),
    botName: z.string().min(1).max(200),
    ownerName: z.string().trim().min(1).max(80).optional(),
    grantedAt: z.number()
  })
)

/** Who acted under the grant: the deputy bot, the owner it acted for, and the host it lives on. */
export const ForkDeputyActorSchema = lazyZodSchema(() =>
  z.object({
    bot: z.string().min(1).max(200),
    botId: z.string().min(1).max(200),
    ownerName: z.string().max(80).optional(),
    /** The machine the deputy bot runs on, when the act was relayed from there. */
    host: z.string().max(200).optional()
  })
)
export type ForkDeputyActor = z.infer<typeof ForkDeputyActorSchema>

/** What the deputy may do. Nothing else: no deletes of bots, homes or chats, no secrets, sign-ins,
 *  settings, guards or caps. */
export const FORK_DEPUTY_ACTIONS = [
  'automation.list',
  'automation.show',
  'automation.runs',
  'automation.create',
  'automation.update',
  'automation.delete',
  'automation.runNow',
  'bots.create'
] as const
export type ForkDeputyAction = (typeof FORK_DEPUTY_ACTIONS)[number]

/** The deputy's new bot: what the Create bot card would make, with no card. */
export const ForkDeputyBotCreateSchema = lazyZodSchema(() =>
  z.object({
    name: NewBotNameSchema,
    agent: z.enum(BOT_AGENTS).optional(),
    seed: BotProposalSeedSchema,
    /** Workspaces on that host it is made for; its first turn offers to take them over. */
    handOff: z.array(HandedWorkspaceSchema).min(1).max(HANDED_WORKSPACES_MAX).optional()
  })
)
export type ForkDeputyBotCreate = z.infer<typeof ForkDeputyBotCreateSchema>

export const ForkDeputyActParams = lazyZodSchema(() =>
  z.object({
    action: z.enum(FORK_DEPUTY_ACTIONS),
    /** The params of the action's own method (`automation.create` and so on), or the new bot. */
    params: z.record(z.string(), z.unknown()).default({}),
    /** A paired server to act on, by name or id; absent is this host. */
    environment: z.string().trim().min(1).max(200).optional(),
    /** Set only by the deputy's own host when it relays the act here; refused from any agent's CLI. */
    relayed: ForkDeputyActorSchema.optional()
  })
)
export type ForkDeputyActParams = z.infer<typeof ForkDeputyActParams>

export const ForkDeputyStatusParams = lazyZodSchema(() => z.object({}))
export const ForkDeputyLogParams = lazyZodSchema(() =>
  z.object({
    limit: z.number().int().min(1).max(500).optional()
  })
)

export type ForkDeputyStatus = {
  grant: { botId: string; bot: string; ownerName: string | null; grantedAt: number } | null
  /** The caller is the deputy bot's own chat. */
  you: boolean
}

export type ForkDeputyLogEntry = {
  at: number
  action: ForkDeputyAction
  /** The deputy bot. */
  bot: string
  botId: string
  ownerName?: string
  /** The paired server it was done on; absent is this host. */
  environment?: string
  /** The host that relayed it here, when done for a deputy on another machine. */
  relayedFrom?: string
  /** The automation or bot it touched. */
  target?: { id?: string; name?: string }
  ok: boolean
  error?: string
}

export type ForkDeputyActResult = { result: unknown; environment?: string }

/** "BOT for NAME" (or "for you"), as the automation and the log show the deputy's work. */
export function forkDeputyByLine(actor: { bot: string; ownerName?: string | null }): string {
  return `${actor.bot} for ${actor.ownerName?.trim() || 'you'}`
}

/** The refusal an agent that is not the deputy reads. */
export const FORK_DEPUTY_REFUSAL =
  'Refused: only the bot your owner made their deputy (Settings > Blackfish > Deputy) may do this, from its own chat. Nothing was changed. To propose a new bot instead, run orca bot create --offer; your owner creates it from the card.'
