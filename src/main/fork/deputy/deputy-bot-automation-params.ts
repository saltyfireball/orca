// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): a bot automation runs with the bot's
// own agent, session and folder, so the agent, model, session and place fields a deputy's client
// always sends are dropped before the automation methods read them, not refused. A plain
// `orca automations create|edit` still refuses them, where they mean the caller expected them used.
// The bot is named as `orca automations create --bot` names it: by id or name, or by the start of its
// id; one that names no bot here is refused as that, not left for the agent check to report.
import type { ForkRuntimeParts } from '../runtime-parts'
import { AutomationBotTarget } from '../../../shared/rpc-contract/automation-bot-params'
import type { AutomationBotTarget as BotTarget } from '../../../shared/automation-bot-target'
import type { Bot } from '../../../shared/bot-types'
import { getCompiledSchema } from '../../schema-validation/zod-schema-compilation'
import { formatZodError, InvalidArgumentError } from '../../runtime/rpc/core'
import type { RuntimeAutomationCommands } from '../../runtime/integrations/automations/runtime-automation-commands'
import { botAutomationAgent } from '../../runtime/integrations/automations/runtime-automation-target'

/** What the bot supplies for a bot automation: its agent and launch choices, session and folder. */
const BOT_OWNED_KEYS = [
  'agentId',
  'extraAgentArgs',
  'launchSetupPatch',
  'reuseSession',
  'runContext',
  'sourceContext',
  'repo',
  'workspace',
  'workspaceMode'
] as const

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

function withoutBotOwned(fields: Record<string, unknown>): Record<string, unknown> {
  const kept = { ...fields }
  for (const key of BOT_OWNED_KEYS) {
    delete kept[key]
  }
  return kept
}

type BotParamsRuntime = ForkRuntimeParts<{ host: 'requireStore' }> & {
  parts: { commands: { automations: Pick<RuntimeAutomationCommands, 'show'> } }
}

/** The shortest start of an id that names a bot, as a short id is shown. */
const MIN_ID_PREFIX = 8

/** The bot `ref` names here: its id, its name (any case), or the start of one bot's id. */
function botNamed(bots: readonly Bot[], ref: string): Bot | undefined {
  const key = ref.trim().toLowerCase()
  const byName = bots.filter((bot) => bot.name.toLowerCase() === key)
  const byPrefix =
    key.length >= MIN_ID_PREFIX ? bots.filter((bot) => bot.id.toLowerCase().startsWith(key)) : []
  return (
    bots.find((bot) => bot.id === ref) ??
    (byName.length === 1 ? byName[0] : undefined) ??
    (byPrefix.length === 1 ? byPrefix[0] : undefined)
  )
}

/** A `bot` target with its bot looked up here; refused when it names no one bot. */
function resolvedTarget(
  runtime: BotParamsRuntime,
  value: unknown
): { target: BotTarget; bot: Bot } {
  const parsed = getCompiledSchema(AutomationBotTarget).safeParse(value)
  if (!parsed.success) {
    throw new InvalidArgumentError(`bot: ${formatZodError(parsed.error)}`)
  }
  const bot = botNamed(runtime.parts.host.requireStore().getBots?.() ?? [], parsed.data.botId)
  if (!bot) {
    throw new InvalidArgumentError(
      `No bot "${parsed.data.botId}" here: bot.botId takes a bot's id or name, as orca bot list shows them. Nothing was changed.`
    )
  }
  return { target: { ...parsed.data, botId: bot.id }, bot }
}

/** `automation.create` params for a bot automation: the bot looked up by id or name, the caller's
 *  agent, launch choices, session and place dropped, and the agent the one the handler takes for
 *  this bot and target. With no `bot` it is a project automation, left as sent. */
export function forkDeputyCreateParams(
  runtime: BotParamsRuntime,
  params: Record<string, unknown>
): Record<string, unknown> {
  if (params.bot === undefined) {
    return params
  }
  const { target, bot } = resolvedTarget(runtime, params.bot)
  return {
    ...withoutBotOwned(params),
    bot: target,
    agentId: botAutomationAgent(target, bot)
  }
}

function isBotAutomation(runtime: BotParamsRuntime, id: unknown): boolean {
  if (typeof id !== 'string') {
    return false
  }
  try {
    return Boolean(runtime.parts.commands.automations.show(id).bot)
  } catch {
    // An unknown id is the handler's own error to give.
    return false
  }
}

/** `automation.update` params: on a bot automation, or one being aimed at a bot, the caller's
 *  agent and place are dropped from `updates`. */
export function forkDeputyUpdateParams(
  runtime: BotParamsRuntime,
  params: Record<string, unknown>
): Record<string, unknown> {
  const updates = plainRecord(params.updates)
  if (!updates || (updates.bot === undefined && !isBotAutomation(runtime, params.id))) {
    return params
  }
  const kept = withoutBotOwned(updates)
  if (updates.bot !== undefined && updates.bot !== null) {
    kept.bot = resolvedTarget(runtime, updates.bot).target
  }
  return { ...params, updates: kept }
}
