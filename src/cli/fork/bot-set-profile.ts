// BAD-1096 (FORK.md "Bot profile from the CLI"): `orca bot set --bot B --name N | --pause | --resume
// | --purpose T | --purpose-file F`. Rename and pause ride on bots.update; the purpose (SOUL.md's
// description) on fork.bots.purpose.set. A pause drops the bot's unread requests, so one that
// would drop any needs --yes.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_PURPOSE_MAX_LENGTH,
  FORK_BOT_PURPOSE_SET_METHOD,
  FORK_BOT_UNREAD_REQUESTS_METHOD,
  normalizeBotPurpose,
  type ForkBotPurposeSetResult,
  type ForkBotUnreadRequestsResult
} from '../../shared/fork/bot-soul-purpose'
import type { HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { readForkTextOrFileFlag } from './result-schema-flag'
import { FORK_ROW_COLOR_INPUT_HELP, parseForkRowColorInput } from '../../shared/fork/bot-row-badges'
import type { ForkBotApprovers } from '../../shared/fork/bot-approvers'

export const BOT_PROFILE_FLAGS = [
  'name',
  'pause',
  'resume',
  'purpose',
  'purpose-file',
  'yes',
  'color',
  'approvers'
]

/** BAD-1159: `color` null clears the bot's row color. */
export type BotProfileChange = {
  name?: string
  paused?: boolean
  purpose?: string
  color?: string | null
  /** BAD-1868: who approves its tool requests from a chat app. */
  approvers?: ForkBotApprovers
}

/** A `--color` value as the row color to save; refused when it is not one. */
export function readForkRowColorFlag(
  flags: Map<string, string | boolean>
): string | null | undefined {
  if (!flags.has('color')) {
    return undefined
  }
  const color = parseForkRowColorInput(getOptionalStringFlag(flags, 'color') ?? '')
  if (color === undefined) {
    throw invalid(`--color takes ${FORK_ROW_COLOR_INPUT_HELP}.`)
  }
  return color
}

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** The rename, pause and purpose the flags ask for; null when they ask none. */
export function readBotProfileChange(
  flags: Map<string, string | boolean>,
  cwd: string
): BotProfileChange | null {
  if (
    !['name', 'pause', 'resume', 'purpose', 'purpose-file', 'color', 'approvers'].some((flag) =>
      flags.has(flag)
    )
  ) {
    return null
  }
  if (flags.has('all')) {
    throw invalid(
      '--name, --pause, --resume, --purpose, --color and --approvers change one bot: use --bot <name>.'
    )
  }
  if (flags.has('pause') && flags.has('resume')) {
    throw invalid('Use either --pause or --resume, not both.')
  }
  const change: BotProfileChange = {}
  if (flags.has('name')) {
    const name = getOptionalStringFlag(flags, 'name')?.trim()
    if (!name) {
      throw invalid('--name takes the new name.')
    }
    change.name = name
  }
  if (flags.has('pause') || flags.has('resume')) {
    change.paused = flags.has('pause')
  }
  const color = readForkRowColorFlag(flags)
  if (color !== undefined) {
    change.color = color
  }
  if (flags.has('approvers')) {
    const value = getOptionalStringFlag(flags, 'approvers')
    if (value !== 'owner' && value !== 'everyone') {
      throw invalid('--approvers takes owner or everyone.')
    }
    change.approvers = value === 'owner' ? 'owner' : 'askers'
  }
  const text = readForkTextOrFileFlag(flags, cwd, 'purpose', BOT_PURPOSE_MAX_LENGTH * 4)
  if (text !== undefined) {
    const purpose = normalizeBotPurpose(text)
    if (!purpose) {
      throw invalid('The purpose is empty.')
    }
    change.purpose = purpose
  }
  return change
}

/** Refuses a name another bot holds, in any case, before anything is saved. */
export function assertBotRenameFree(bots: readonly Bot[], bot: Bot, name: string): void {
  const key = name.toLowerCase()
  const holder = bots.find((entry) => entry.id !== bot.id && entry.name.toLowerCase() === key)
  if (holder) {
    throw invalid(`Another bot is already named ${holder.name}; pick another name.`)
  }
}

/** How many unread requests a pause drops; refused above 0 without --yes, since they are lost. */
export async function confirmBotPause(ctx: HandlerContext, bot: Bot): Promise<number> {
  const unread = await ctx.client.call<ForkBotUnreadRequestsResult>(
    FORK_BOT_UNREAD_REQUESTS_METHOD,
    { botId: bot.id }
  )
  const count = unread.result.count
  if (count > 0 && !ctx.flags.has('yes')) {
    throw invalid(
      `Pausing ${bot.name} drops ${count} unread request${count === 1 ? '' : 's'}: each sender is told it was not read. Nothing changed. Add --yes to pause anyway.`
    )
  }
  return count
}

export async function setBotPurpose(
  ctx: HandlerContext,
  bot: Bot,
  purpose: string
): Promise<ForkBotPurposeSetResult> {
  return (
    await ctx.client.call<ForkBotPurposeSetResult>(FORK_BOT_PURPOSE_SET_METHOD, {
      botId: bot.id,
      purpose
    })
  ).result
}
