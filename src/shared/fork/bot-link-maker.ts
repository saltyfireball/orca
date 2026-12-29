// BAD-2218 (FORK.md "Removing a teammate ends the chat links they made"): who connected a bot's
// Telegram bot or Lark app, kept on the link. Links made before this was recorded have none.
import * as z from 'zod'

export type ForkLinkMaker = 'owner' | { accountId: string }

type MadeLink = { madeBy?: ForkLinkMaker }
type LinkedBot = {
  telegramBots?: readonly (MadeLink & {
    telegramBotId: string
    botUsername: string
    ownerName?: string
  })[]
  larkApps?: readonly (MadeLink & {
    appId: string
    region: 'feishu' | 'lark'
    botName?: string
    ownerName?: string
  })[]
}

/** A damaged value reads as unknown, never voids the bot. */
export const forkLinkMakerField = () => ({
  madeBy: z
    .union([z.literal('owner'), z.object({ accountId: z.string().min(1) })])
    .optional()
    .catch(undefined)
})

/** Hook in stampBotLinkOwners: an edit that rebuilds a link leaves its maker as it was. */
export function forkKeepLinkMaker<T extends MadeLink>(link: T, was: T | undefined): T {
  const madeBy = link.madeBy ?? was?.madeBy
  return madeBy ? { ...link, madeBy } : link
}

export type ForkMadeLink = {
  source: 'telegram' | 'lark'
  id: string
  /** Where it is and, once claimed, whom it answers there as the owner. */
  name: string
  madeBy: ForkLinkMaker | undefined
}

export function forkMadeLinks(bot: LinkedBot): ForkMadeLink[] {
  const named = (where: string, ownerName: string | undefined) =>
    ownerName ? `${where} (answers ${ownerName} as its owner)` : where
  return [
    ...(bot.telegramBots ?? []).map((link) => ({
      source: 'telegram' as const,
      id: link.telegramBotId,
      name: named(`Telegram @${link.botUsername}`, link.ownerName),
      madeBy: link.madeBy
    })),
    ...(bot.larkApps ?? []).map((link) => ({
      source: 'lark' as const,
      id: link.appId,
      name: named(
        `${link.region === 'feishu' ? 'Feishu' : 'Lark'} ${link.botName ?? link.appId}`,
        link.ownerName
      ),
      madeBy: link.madeBy
    }))
  ]
}
