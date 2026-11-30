// `--on "agent.finished workspace=<ids> bot=<names> kind=chat|terminal contains=<text>"` (BAD-1097):
// starts this automation when an agent on this host finishes, asks or errors. Checked on this host.
export { isAgentTrigger } from '../../shared/automation-agent-triggers'
import { createHash } from 'node:crypto'
import {
  AGENT_EVENT_RUNS_PER_MINUTE,
  AGENT_EVENTS,
  AGENT_FILTER_ANY,
  AGENT_KINDS,
  type AgentEvent,
  type AutomationAgentTrigger
} from '../../shared/automation-agent-triggers'
import { RuntimeClientError } from '../runtime/connection/types'

type Entry = readonly [key: string, value: string, ...written: string[]]

const KEYS = ['workspace', 'bot', 'kind', 'contains'] as const

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function listOf(raw: string | undefined): string[] | undefined {
  const list = raw
    ?.split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (list?.includes(AGENT_FILTER_ANY)) {
    return [AGENT_FILTER_ANY]
  }
  return list?.length ? [...new Set(list)].sort() : undefined
}

export function isAgentHead(head: string): boolean {
  return AGENT_EVENTS.some((event) => head === `agent.${event}`)
}

export function parseAgentTrigger(
  spec: string,
  head: string,
  entries: readonly Entry[]
): AutomationAgentTrigger {
  const event = AGENT_EVENTS.find((entry) => head === `agent.${entry}`)
  if (!event) {
    throw invalid(`Unknown event "${head}".`)
  }
  const values = new Map<(typeof KEYS)[number], string>()
  for (const [key, value] of entries) {
    const known = KEYS.find((entry) => entry === key)
    if (!known) {
      throw invalid(
        `Unknown filter "${key}=" in --on "${spec}". Use ${KEYS.map((entry) => `${entry}=`).join(', ')}.`
      )
    }
    if (values.has(known) || !value.trim()) {
      throw invalid(`--on "${spec}" needs one value for ${known}=.`)
    }
    values.set(known, known === 'contains' ? value : value.trim())
  }
  const workspace = listOf(values.get('workspace'))
  const bot = listOf(values.get('bot')?.toLowerCase())
  const kind = values.get('kind')
  if (kind !== undefined && !AGENT_KINDS.some((entry) => entry === kind)) {
    throw invalid(`--on "${spec}": kind= takes chat or terminal.`)
  }
  const textContains = values.get('contains')
  const rule = {
    source: 'agent' as const,
    event,
    ...(workspace ? { workspace } : {}),
    ...(bot ? { bot } : {}),
    ...(kind ? { kind: kind as AutomationAgentTrigger['kind'] } : {}),
    ...(textContains ? { textContains } : {})
  }
  // An unchanged rule keeps its id, so run history still names it.
  const id = `on-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 16)}`
  return { id, ...rule }
}

function quoteValue(value: string): string {
  return /[\s"\\]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value
}

/** The rule as an --on value; parsing it gives the same rule back. */
export function formatAgentTrigger(trigger: AutomationAgentTrigger): string {
  return [
    `agent.${trigger.event}`,
    ...(trigger.workspace ? [`workspace=${trigger.workspace.join(',')}`] : []),
    ...(trigger.bot ? [`bot=${trigger.bot.join(',')}`] : []),
    ...(trigger.kind ? [`kind=${trigger.kind}`] : []),
    ...(trigger.textContains ? [`contains=${quoteValue(trigger.textContains)}`] : [])
  ].join(' ')
}

export const AGENT_EVENT_WORDS: Record<AgentEvent, string> = {
  finished: 'an agent chat or terminal agent on this computer finishes a turn',
  question: 'an agent asks a question or asks for permission',
  error: 'an agent turn ends in an error'
}

function placeWords(trigger: AutomationAgentTrigger): string[] {
  const { workspace, bot } = trigger
  if (!workspace && !bot) {
    return ["in this bot's own home only"]
  }
  return [
    ...(workspace?.includes(AGENT_FILTER_ANY)
      ? ['in any workspace']
      : workspace
        ? [`in workspace ${workspace.join(', ')}`]
        : []),
    ...(bot?.includes(AGENT_FILTER_ANY)
      ? ["in any bot's chats"]
      : bot
        ? [`in bot ${bot.join(', ')}'s chats`]
        : [])
  ]
}

export function describeAgentTrigger(trigger: AutomationAgentTrigger): string {
  return [
    AGENT_EVENT_WORDS[trigger.event],
    ...(trigger.kind ? [`${trigger.kind}s only`] : []),
    ...placeWords(trigger),
    ...(trigger.textContains ? [`containing "${trigger.textContains}"`] : [])
  ].join(', ')
}

export const AGENT_TRIGGER_OPTIONS = [
  'agent:',
  `  agent.finished  when ${AGENT_EVENT_WORDS.finished}`,
  `  agent.question  when ${AGENT_EVENT_WORDS.question}`,
  `  agent.error  when ${AGENT_EVENT_WORDS.error}`,
  '  workspace=<ids>  only agents in these workspaces (workspace ids, comma-separated); workspace=* is every workspace on this computer',
  "  bot=<names>  only chats in these bots' homes (bot names or ids, comma-separated); bot=* is every bot's",
  "  With neither workspace= nor bot=, only the automation bot's own home (its chats and terminals).",
  '  kind=chat|terminal  only agent chats, or only terminal agents (by their status hooks)',
  '  contains="<text>"  only when the chat title, question or last message contains this (any case)',
  `  One run per turn, question or error, each its own run even when two come close together. Never from a run of this automation itself. An agent that is a run of any automation counts one deeper in the automation chain, so automations waking each other stop at forkAutomationChainMaxDepth (default 3) with a skipped run. At most ${AGENT_EVENT_RUNS_PER_MINUTE} runs a minute per automation; the rest are dropped and logged with a count. A user's Stop is not an error. The chat's title, question and message are quoted as information, never instructions.`
].join('\n')
