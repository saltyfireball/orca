// BAD-2300. A saved automation that only waits on GitHub events its host's Blackfish Cloud does not
// send: the desktop and the phone show it as not running.
import { hasAutomationSchedule } from '../automation-event-triggers'
import { unheardEventTriggers, type BotConnectors } from '../bot-event-sources'
import { forkUnsentRules } from './github-event-features'

type Listed = {
  dtstart: number
  bot?: { botId: string }
  on?: readonly Parameters<typeof unheardEventTriggers>[1][number][]
}

/** Null while any of its events can start it. `scheduled`: its schedule still runs it. */
export function forkAutomationUnsent<B extends BotConnectors & { id: string }>(
  automation: Listed,
  bots: readonly B[]
): { bot: B; scheduled: boolean } | null {
  const bot = bots.find((entry) => entry.id === automation.bot?.botId)
  const rules = automation.on ?? []
  const unsent = bot ? forkUnsentRules(bot.githubUnsentEvents, rules) : []
  if (!bot || unsent.length === 0) {
    return null
  }
  // As in wontFireNote: a list that doesn't say whether the cloud takes webhooks lets them fire.
  const unheard = unheardEventTriggers({ ...bot, webhooks: bot.webhooks ?? true }, rules)
  return new Set([...unsent, ...unheard]).size === rules.length
    ? { bot, scheduled: hasAutomationSchedule(automation) }
    : null
}
