// BAD-2218 (FORK.md "Removing a teammate ends the chat links they made"): the links Remove access leaves
// connected because nobody recorded who made them, named for the owner to judge.
import type { Bot } from '#shared/bot-types'
import { forkMadeLinks } from '#shared/fork/bot-link-maker'

export function forkUnknownMakerNote(
  bot: Pick<Bot, 'telegramBots' | 'larkApps'>,
  firstName: string
): string | null {
  const names = forkMadeLinks(bot)
    .filter((link) => link.madeBy === undefined)
    .map((link) => link.name)
  return names.length > 0
    ? `Who connected ${names.join(', ')} was not recorded, so it stays connected. If ${firstName} did, remove it in Connectors.`
    : null
}
