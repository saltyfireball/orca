// BAD-635 (FORK.md "Bot model from the CLI"): `orca bot set`, through bots.list and bots.update,
// the calls a bot's settings make. Agents may run it: a model is a cost choice, not a limit on what
// a bot may do, and bots.update already lets the local CLI change a bot's launch.
import { errorMessage } from '../../shared/errors/error-message'
import type { Bot } from '../../shared/bot-types'
import type { BotLaunch } from '../../shared/bots/chats/bot-launch'
import {
  describeForkBotLaunch,
  forkBotLaunchAfter,
  type ForkBotLaunchChange
} from '../../shared/fork/launch-defaults/launch-defaults-bot'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { BotsListResult } from '../bots/bot'
import { readForkBotAgentPick, type ForkBotAgentPick } from './custom-acp-bot-agent'
import {
  assertBotRenameFree,
  confirmBotPause,
  readBotProfileChange,
  setBotPurpose
} from './bot-set-profile'
import {
  assertBotTidiesUp,
  describeBotTidyUp,
  FORK_BOT_SHOW_HANDLERS,
  readBotTidyUpFlag
} from './bot-set-tidy-up'
import { botTidyUp, type BotTidyUp } from '../../shared/bots/soul-memory/bot-tidy-up'
import { forkCliCallerReport } from './caller-reason'
import { forkBotApprovers, type ForkBotApprovers } from '../../shared/fork/bot-approvers'
import { approversWords } from './bot-set-tidy-up'
import { isUpstreamBotSet } from './bot-set-upstream'
import { BOT_SET_HANDLERS } from '../bots/bot-set'

export type BotSetRow = {
  id: string
  name: string
  agent: string
  /** BAD-873: the custom ACP agent a `custom-acp` bot runs. */
  customAcpAgent?: string
  launch: BotLaunch | null
  /** BAD-1096: set when the call paused or resumed the bot. */
  paused?: boolean
  /** BAD-1096: the unread requests a pause dropped. */
  droppedRequests?: number
  /** BAD-1096: the purpose written to SOUL.md, and whether the file changed. */
  purpose?: string
  purposeChanged?: boolean
  /** BAD-1159: set when the call set the bot's row color; null is none. */
  color?: string | null
  /** BAD-1318: set when the call set the bot's Tidy-up, as saved. */
  tidyUp?: BotTidyUp
  /** BAD-1868: set when the call set who approves its tool requests from a chat app. */
  approvers?: ForkBotApprovers
}
export type BotSetResult = { bots: BotSetRow[] }

type Selection = { bot?: string; all: boolean; agent?: string }

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** Which bots the flags name; throws on none, both or a model across agents. */
export function selectBotsToSet(
  bots: readonly Bot[],
  selection: Selection,
  change: ForkBotLaunchChange
): Bot[] {
  if (Boolean(selection.bot) === selection.all) {
    throw invalid('Name one bot with --bot <name>, or every bot with --all.')
  }
  let chosen: Bot[]
  if (selection.bot) {
    const key = selection.bot.toLowerCase()
    const bot =
      bots.find((entry) => entry.id === selection.bot) ??
      bots.find((entry) => entry.name.toLowerCase() === key)
    if (!bot) {
      throw invalid(`No bot named ${selection.bot}.`)
    }
    chosen = [bot]
  } else {
    chosen = selection.agent ? bots.filter((bot) => bot.agent === selection.agent) : [...bots]
    if (chosen.length === 0) {
      throw invalid(selection.agent ? `No ${selection.agent} bots.` : 'No bots.')
    }
  }
  const agents = new Set(chosen.map((bot) => bot.agent))
  if (change.model && agents.size > 1) {
    throw invalid(
      `A model belongs to one agent and these bots run ${[...agents].join(', ')}. Add --agent <agent>.`
    )
  }
  return chosen
}

function readLaunchChoice(
  flags: Map<string, string | boolean>,
  name: 'model' | 'effort'
): string | undefined {
  if (!flags.has(name)) {
    return undefined
  }
  const value = getOptionalStringFlagAllowingEmpty(flags, name)?.trim()
  if (!value) {
    throw invalid(`--${name} needs a value.`)
  }
  return value
}

export function readBotLaunchChange(flags: Map<string, string | boolean>): ForkBotLaunchChange {
  // A blank --model or --effort (an unset variable) is refused, not dropped (BAD-1897).
  const model = readLaunchChoice(flags, 'model')
  const effort = readLaunchChoice(flags, 'effort')
  const clear = flags.has('clear')
  if (clear && (model || effort)) {
    throw invalid('--clear removes the model and effort; leave out --model and --effort.')
  }
  if (!clear && !model && !effort) {
    throw invalid('Say what to set: --model <id>, --effort <level> or --clear.')
  }
  return clear ? { clear } : { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
}

export function formatBotSetResult(result: BotSetResult): string {
  return result.bots
    .map((bot) =>
      [
        `${bot.name} (${bot.customAcpAgent ?? bot.agent}): ${describeForkBotLaunch(bot.launch)}`,
        ...(bot.paused === undefined
          ? []
          : [
              bot.paused
                ? `  paused; dropped ${bot.droppedRequests ?? 0} unread request${bot.droppedRequests === 1 ? '' : 's'}`
                : '  resumed'
            ]),
        ...(bot.purpose === undefined
          ? []
          : [`  purpose${bot.purposeChanged ? '' : ' (unchanged)'}: ${bot.purpose}`]),
        ...(bot.color === undefined ? [] : [`  color: ${bot.color ?? 'none'}`]),
        ...(bot.tidyUp === undefined ? [] : [`  tidy-up: ${describeBotTidyUp(bot.tidyUp)}`]),
        ...(bot.approvers === undefined
          ? []
          : [`  approves tool requests: ${approversWords(bot.approvers)}`])
      ].join('\n')
    )
    .join('\n')
}

const LAUNCH_FLAGS = ['model', 'effort', 'clear']

/** The update for one bot: its new agent when --bot names one, and its launch when a change is
 *  asked; a new agent starts from no launch, since a model belongs to its agent. */
function botSetUpdates(
  bot: Bot,
  pick: ForkBotAgentPick | null,
  change: ForkBotLaunchChange | null
): Record<string, unknown> {
  const launch = change
    ? forkBotLaunchAfter(pick ? undefined : bot.launch, change, pick?.agent ?? bot.agent)
    : undefined
  return { ...pick, ...(launch !== undefined ? { launch } : {}) }
}

export const FORK_BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    // BAD-2008: one bot's agent, model or effort alone is upstream's validated setup edit.
    if (await isUpstreamBotSet(ctx)) {
      return await BOT_SET_HANDLERS['bot set']!(ctx)
    }
    // BAD-873: with --bot, --agent moves the bot to that agent, a custom ACP agent's name too.
    const agentFlag = getOptionalStringFlag(ctx.flags, 'agent')
    const pick =
      ctx.flags.has('bot') && agentFlag ? await readForkBotAgentPick(ctx, agentFlag) : null
    const launchAsked = LAUNCH_FLAGS.some((flag) => ctx.flags.has(flag))
    // BAD-1096: rename, pause or resume and purpose, for one bot.
    const profile = readBotProfileChange(ctx.flags, ctx.cwd)
    // BAD-1318: Tidy-up on or off, and how often, for one bot.
    const tidyUp = readBotTidyUpFlag(ctx.flags)
    if (tidyUp && !ctx.flags.has('bot')) {
      throw invalid('--tidy-up sets one bot: name it with --bot <name>.')
    }
    const change =
      (pick || profile || tidyUp) && !launchAsked ? null : readBotLaunchChange(ctx.flags)
    if (pick?.agent === 'custom-acp' && change) {
      throw invalid(
        `${agentFlag} is a custom ACP agent, which picks its own model; leave out --model, --effort and --clear.`
      )
    }
    const listed = await ctx.client.call<BotsListResult>('bots.list')
    const chosen = selectBotsToSet(
      listed.result.bots,
      {
        bot: getOptionalStringFlag(ctx.flags, 'bot'),
        all: ctx.flags.has('all'),
        agent: pick ? undefined : agentFlag
      },
      change ?? {}
    )
    if (profile?.name !== undefined) {
      assertBotRenameFree(listed.result.bots, chosen[0]!, profile.name)
    }
    if (tidyUp) {
      assertBotTidiesUp(pick ? { name: chosen[0]!.name, agent: pick.agent } : chosen[0]!)
    }
    const dropped = profile?.paused === true ? await confirmBotPause(ctx, chosen[0]!) : undefined
    // Each launch is checked before any is saved, so a bad choice changes no bot.
    const planned = chosen.map((bot) => {
      try {
        return {
          bot,
          updates: {
            ...botSetUpdates(bot, pick, change),
            ...(profile?.name !== undefined ? { name: profile.name } : {}),
            ...(profile?.paused !== undefined ? { paused: profile.paused } : {}),
            ...(profile?.color !== undefined ? { forkRowColor: profile.color } : {}),
            ...(profile?.approvers ? { forkApprovers: profile.approvers } : {}),
            ...(tidyUp ? { tidyUp } : {})
          }
        }
      } catch (error) {
        throw invalid(`${bot.name}: ${errorMessage(error)}`)
      }
    })
    const rows: BotSetRow[] = []
    for (const { bot, updates } of planned) {
      const saved =
        Object.keys(updates).length > 0
          ? await ctx.client.call<{ bot: Bot }>('bots.update', {
              botId: bot.id,
              updates,
              // BAD-1479, BAD-1868: an agent's pause, resume or wider approvers wait for a person.
              ...(updates.paused !== undefined || updates.forkApprovers === 'askers'
                ? forkCliCallerReport(ctx.flags)
                : {})
            })
          : { result: { bot } }
      const written =
        profile?.purpose !== undefined
          ? await setBotPurpose(ctx, saved.result.bot, profile.purpose).catch((error: unknown) => {
              const why = errorMessage(error)
              throw invalid(
                Object.keys(updates).length > 0
                  ? `Saved ${saved.result.bot.name}'s other changes, but not its purpose: ${why}`
                  : why
              )
            })
          : undefined
      rows.push({
        id: bot.id,
        name: saved.result.bot.name,
        agent: saved.result.bot.agent,
        ...(saved.result.bot.customAcpAgent
          ? { customAcpAgent: saved.result.bot.customAcpAgent }
          : {}),
        launch: saved.result.bot.launch ?? null,
        ...(profile?.paused !== undefined
          ? {
              paused: saved.result.bot.paused === true,
              ...(dropped !== undefined ? { droppedRequests: dropped } : {})
            }
          : {}),
        ...(written ? { purpose: written.purpose, purposeChanged: written.changed } : {}),
        ...(profile?.color !== undefined ? { color: saved.result.bot.forkRowColor ?? null } : {}),
        ...(tidyUp ? { tidyUp: botTidyUp(saved.result.bot) } : {}),
        ...(profile?.approvers ? { approvers: forkBotApprovers(saved.result.bot) } : {})
      })
    }
    printResult({ ...listed, result: { bots: rows } }, ctx.json, formatBotSetResult)
  },
  ...FORK_BOT_SHOW_HANDLERS
}
