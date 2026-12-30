// Sharing a bot with people by email, from its owner's Orca: Orca accounts and invites (Bot.shares).
import * as z from 'zod'
import {
  BOT_MAX_SHARES,
  BotShareEmailSchema,
  normalizeShareEmail
} from '../bots/sharing/bot-team-shares'
import { requiredString } from './rpc-param-primitives'
import { BotShareGitHubLoginSchema, normalizeShareGitHubLogin } from '../fork/bot-share-github'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const normalizeShareGitHubLoginText = (raw: string): string => normalizeShareGitHubLogin(raw) ?? raw

const BotId = requiredString('Missing bot')

export const BotTeamSharesAdd = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    emails: z
      .array(z.string().transform(normalizeShareEmail).pipe(BotShareEmailSchema))
      .max(BOT_MAX_SHARES),
    // Fork (BAD-1987): GitHub logins (a leading @ dropped), taken only on Blackfish Cloud.
    githubLogins: z
      .array(z.string().transform(normalizeShareGitHubLoginText).pipe(BotShareGitHubLoginSchema))
      .max(BOT_MAX_SHARES)
      .optional()
  })
)

export const BotTeamSharesRemove = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    shareId: requiredString('Missing share')
  })
)

/** Sends an invite's email again, or asks a declined account again. */
export const BotTeamSharesResend = lazyZodSchema(() =>
  BotTeamSharesRemove.extend({
    /** From Resend, which never asks again. Older clients leave it out of both. */
    emailOnly: z.boolean().optional()
  })
)
