// Fork (BAD-1097, FORK.md "Agent event triggers"): an automation that starts when an agent chat or
// terminal agent on this host finishes a turn, asks a question or errors. Matched on this host,
// never sent to Orca Cloud.
import { isChainTrigger } from './automation-chain-triggers'

export const AGENT_EVENT_SOURCE = 'agent' as const

export const AGENT_EVENTS = ['finished', 'question', 'error'] as const
export type AgentEvent = (typeof AGENT_EVENTS)[number]

export const AGENT_KINDS = ['chat', 'terminal'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

/** Most runs one automation starts on agent events in a minute; the rest are dropped and counted. */
export const AGENT_EVENT_RUNS_PER_MINUTE = 6

/** workspace=* or bot=*: every agent on this host, not only the automation bot's own home. */
export const AGENT_FILTER_ANY = '*'

const MAX_FILTER_LENGTH = 200
const MAX_FILTER_VALUES = 10

export type AutomationAgentTrigger = {
  id: string
  source: typeof AGENT_EVENT_SOURCE
  event: AgentEvent
  /** Only agents in these workspaces, by workspace id; `*` means any. */
  workspace?: string[]
  /** Only chats in these bots' homes, by bot id or name (any case); `*` means any. With neither
   *  filter, only the automation bot's own home. */
  bot?: string[]
  /** Only chats or only terminal agents; absent means both. */
  kind?: AgentKind
  /** Matched case-insensitively against the event's text (title, question, last message). */
  textContains?: string
}

export function isAgentTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: typeof AGENT_EVENT_SOURCE }> {
  return trigger.source === AGENT_EVENT_SOURCE
}

/** A rule only this host matches: another automation's run (BAD-689) or an agent event. */
export function isHostTrigger(trigger: { source: string }): boolean {
  return isChainTrigger(trigger) || isAgentTrigger(trigger)
}

/** Checks an agent rule and says it was one, so the caller skips the connector checks. */
export function assertedAgentTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: typeof AGENT_EVENT_SOURCE }> {
  if (!isAgentTrigger(trigger)) {
    return false
  }
  assertAgentTrigger(trigger as unknown as AutomationAgentTrigger)
  return true
}

export function assertAgentTrigger(trigger: AutomationAgentTrigger): void {
  const lists = [trigger.workspace ?? [], trigger.bot ?? []]
  if (
    lists.some((list) => list.length > MAX_FILTER_VALUES) ||
    [...lists.flat(), trigger.textContains ?? ''].some((text) => text.length > MAX_FILTER_LENGTH)
  ) {
    throw new Error(`The agent.${trigger.event} trigger's filters are too long.`)
  }
  if (trigger.kind !== undefined && !AGENT_KINDS.includes(trigger.kind)) {
    throw new Error(`agent.${trigger.event} takes kind=chat or kind=terminal.`)
  }
}
