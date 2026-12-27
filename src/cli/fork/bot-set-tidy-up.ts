// BAD-1318 (FORK.md "Bot Tidy-up from the CLI"): `orca bot set --bot B --tidy-up on|off|night|week`
// and `orca bot show --bot B`. The switch rides on bots.update's `tidyUp`, the call the bot's
// Settings make, so the host stamps `since` when it turns on and its runner reads it at the next tick.
import { forkBotApprovers, type ForkBotApprovers } from '../../shared/fork/bot-approvers'
import type { Bot } from '../../shared/bot-types'
import { tidyUpSupported } from '../../shared/bot-types'
import type { BotLaunch } from '../../shared/bots/chats/bot-launch'
import {
  botTidyUp,
  type BotTidyUp,
  type TidyUpEvery
} from '../../shared/bots/soul-memory/bot-tidy-up'
import { describeForkBotLaunch } from '../../shared/fork/launch-defaults/launch-defaults-bot'
import { getOptionalStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { BotsListResult } from '../bots/bot'

export const BOT_TIDY_UP_VALUES = ['on', 'off', 'night', 'week'] as const

/** The partial setting bots.update takes: only the fields the value changes. */
export type BotTidyUpPatch = { on: boolean; every?: TidyUpEvery }

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** `--tidy-up` as the update to send; undefined when the flag is absent. `on` keeps the bot's
 *  `every`; `night` and `week` turn it on with that `every`. */
export function readBotTidyUpFlag(
  flags: Map<string, string | boolean>
): BotTidyUpPatch | undefined {
  if (!flags.has('tidy-up')) {
    return undefined
  }
  const value = getOptionalStringFlag(flags, 'tidy-up')?.trim().toLowerCase()
  switch (value) {
    case 'off':
      return { on: false }
    case 'on':
      return { on: true }
    case 'night':
    case 'week':
      return { on: true, every: value }
    case undefined:
    default:
      throw invalid(`--tidy-up takes ${BOT_TIDY_UP_VALUES.join(', ')}.`)
  }
}

/** Refuses a bot whose agent never tidies, where the setting would do nothing. */
export function assertBotTidiesUp(bot: { name: string; agent: string }): void {
  if (!tidyUpSupported(bot.agent)) {
    throw invalid(`${bot.name} runs ${bot.agent}, which has no Tidy-up.`)
  }
}

/** The setting as a line: "on, each night (since ...)" or "off". */
export function describeBotTidyUp(setting: BotTidyUp): string {
  if (!setting.on) {
    return 'off'
  }
  const since =
    setting.since !== undefined ? ` (on since ${new Date(setting.since).toISOString()})` : ''
  return `on, ${setting.every === 'night' ? 'each night' : 'once a week'}${since}`
}

/** BAD-1868: who approves a bot's tool requests from a chat app, in words. */
export function approversWords(approvers: ForkBotApprovers): string {
  return approvers === 'askers' ? 'everyone who can ask' : 'the owner only'
}

export type BotShowResult = {
  bot: {
    id: string
    name: string
    agent: string
    customAcpAgent?: string
    paused: boolean
    launch: BotLaunch | null
    /** The Tidy-up setting with its defaults filled in; null for an agent that has none. */
    tidyUp: BotTidyUp | null
    /** BAD-1868: owner, or askers (everyone on Who can ask). */
    approvers: ForkBotApprovers
  }
}

export function botShowRow(bot: Bot): BotShowResult['bot'] {
  return {
    id: bot.id,
    name: bot.name,
    agent: bot.agent,
    ...(bot.customAcpAgent ? { customAcpAgent: bot.customAcpAgent } : {}),
    paused: bot.paused === true,
    launch: bot.launch ?? null,
    tidyUp: tidyUpSupported(bot.agent) ? botTidyUp(bot) : null,
    approvers: forkBotApprovers(bot)
  }
}

export function formatBotShow({ bot }: BotShowResult): string {
  return [
    `${bot.name} (${bot.customAcpAgent ?? bot.agent}${bot.paused ? ', paused' : ''})  id: ${bot.id}`,
    `  launch: ${describeForkBotLaunch(bot.launch)}`,
    `  tidy-up: ${bot.tidyUp ? describeBotTidyUp(bot.tidyUp) : 'none for this agent'}`,
    `  approves tool requests: ${approversWords(bot.approvers)}`
  ].join('\n')
}

export const FORK_BOT_SHOW_HANDLERS: Record<string, CommandHandler> = {
  'bot show': async (ctx) => {
    const selector = getOptionalStringFlag(ctx.flags, 'bot')?.trim()
    if (!selector) {
      throw invalid('Name the bot with --bot <name>.')
    }
    const listed = await ctx.client.call<BotsListResult>('bots.list')
    const key = selector.toLowerCase()
    const bot =
      listed.result.bots.find((entry) => entry.id === selector) ??
      listed.result.bots.find((entry) => entry.name.toLowerCase() === key)
    if (!bot) {
      throw invalid(`No bot named ${selector}.`)
    }
    printResult({ ...listed, result: { bot: botShowRow(bot) } }, ctx.json, formatBotShow)
  }
}
