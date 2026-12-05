// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): a bot automation runs with the bot's
// own agent, session and folder, so the agent, model, session and place fields a deputy's client
// always sends are dropped before the automation methods read them, not refused. A plain
// `orca automations create|edit` still refuses them, where they mean the caller expected them used.
import { AutomationBotTarget } from '../../../shared/rpc-contract/automation-bot-params'
import { getCompiledSchema } from '../../schema-validation/zod-schema-compilation'
import type { RpcContext } from '../../runtime/rpc/core'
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

type BotParamsRuntime = Pick<RpcContext['runtime'], 'requireStore' | 'showAutomation'>

/** `automation.create` params for a bot automation: the caller's agent, launch choices, session and
 *  place dropped, and the agent the one the handler takes for this bot and target. A target or bot
 *  that does not resolve is left for the handler's own error. */
export function forkDeputyCreateParams(
  runtime: BotParamsRuntime,
  params: Record<string, unknown>
): Record<string, unknown> {
  const target = getCompiledSchema(AutomationBotTarget).safeParse(params.bot)
  if (!target.success) {
    return params
  }
  const bot = runtime
    .requireStore()
    .getBots?.()
    .find((entry) => entry.id === target.data.botId)
  if (!bot) {
    return params
  }
  return { ...withoutBotOwned(params), agentId: botAutomationAgent(target.data, bot) }
}

function isBotAutomation(runtime: BotParamsRuntime, id: unknown): boolean {
  if (typeof id !== 'string') {
    return false
  }
  try {
    return Boolean(runtime.showAutomation(id).bot)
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
  if (!updates || (!plainRecord(updates.bot) && !isBotAutomation(runtime, params.id))) {
    return params
  }
  return { ...params, updates: withoutBotOwned(updates) }
}
