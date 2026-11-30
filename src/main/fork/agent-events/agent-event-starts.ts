// Fork (BAD-1097, FORK.md "Agent event triggers"): which automations an agent's finish, question or
// error starts. Pure; the source hands each start to the event path every trigger uses.
import {
  AGENT_EVENT_RUNS_PER_MINUTE,
  AGENT_FILTER_ANY,
  isAgentTrigger,
  type AgentEvent,
  type AgentKind,
  type AutomationAgentTrigger
} from '../../../shared/automation-agent-triggers'
import {
  MAX_AUTOMATION_EVENT_TEXT_LENGTH,
  type AutomationRunEvent
} from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import { chainDepthOfRun } from '../../automations/automation-chain-runs'

const MAX_DETAIL_CHARS = 2400

/** One finish, question or error of one agent. */
export type AgentOccurrence = {
  event: AgentEvent
  kind: AgentKind
  /** The chat's session id, or the terminal agent's pane key. */
  agentId: string
  /** The turn, prompt or transition: with agentId and event, one key per occurrence. */
  occurrenceId: string
  title: string | null
  workspaceId: string | null
  bot: { id: string; name: string } | null
  /** The question, the error, or the agent's last message. */
  detail: string | null
  /** A terminal agent's handle, for `orca terminal` commands. */
  terminalHandle?: string | null
  occurredAt: number
}

export type AgentEventStart = {
  automationId: string
  event: AutomationRunEvent
  /** Set when the depth limit stops this start: the run history line saying why. */
  refusal?: string
}

export function agentEventKey(occurrence: AgentOccurrence): string {
  const { kind, agentId, occurrenceId, event } = occurrence
  return `agent:${kind}:${agentId}:${occurrenceId}:${event}`
}

const STATE_WORDS: Record<AgentEvent, string> = {
  finished: 'finished its turn',
  question: 'is asking a question',
  error: 'ended its turn in an error'
}

const DETAIL_LABELS: Record<AgentEvent, string> = {
  finished: 'Last message (end of it)',
  question: 'Question',
  error: 'Error'
}

export function describeAgentOccurrence(occurrence: AgentOccurrence): string {
  const { kind, title, detail, event } = occurrence
  const who = kind === 'chat' ? 'Agent chat' : 'Terminal agent'
  const clipped =
    detail &&
    (event === 'finished' ? detail.slice(-MAX_DETAIL_CHARS) : detail.slice(0, MAX_DETAIL_CHARS))
  return [
    `${who}${title ? ` "${title}"` : ''} ${STATE_WORDS[event]}.`,
    kind === 'chat'
      ? `Orca session: ${ORCA_SESSION_ADDRESS_PREFIX}${occurrence.agentId}`
      : `Terminal: ${occurrence.terminalHandle ?? occurrence.agentId}`,
    ...(occurrence.workspaceId ? [`Workspace: ${occurrence.workspaceId}`] : []),
    ...(occurrence.bot ? [`Bot: ${occurrence.bot.name}`] : []),
    ...(clipped ? [`${DETAIL_LABELS[event]}:\n${clipped}`] : [])
  ]
    .join('\n')
    .slice(0, MAX_AUTOMATION_EVENT_TEXT_LENGTH)
}

function matches(
  rule: AutomationAgentTrigger,
  occurrence: AgentOccurrence,
  text: string,
  ownBotId: string
): boolean {
  const bot = occurrence.bot
  return (
    rule.event === occurrence.event &&
    (rule.kind === undefined || rule.kind === occurrence.kind) &&
    (rule.workspace === undefined ||
      rule.workspace.includes(AGENT_FILTER_ANY) ||
      (occurrence.workspaceId !== null && rule.workspace.includes(occurrence.workspaceId))) &&
    // No workspace= or bot= is the automation bot's own home only.
    (rule.bot === undefined
      ? rule.workspace !== undefined || bot?.id === ownBotId
      : rule.bot.includes(AGENT_FILTER_ANY) ||
        (bot !== null &&
          rule.bot.some(
            (entry) =>
              entry.toLowerCase() === bot.id.toLowerCase() ||
              entry.toLowerCase() === bot.name.toLowerCase()
          ))) &&
    (rule.textContains === undefined ||
      text.toLowerCase().includes(rule.textContains.toLowerCase()))
  )
}

/** A run of the automation itself is this agent: its own turn must not wake it again. */
export function isOwnRunAgent(
  runs: readonly Pick<AutomationRun, 'chatSessionId' | 'terminalPaneKey'>[],
  occurrence: Pick<AgentOccurrence, 'kind' | 'agentId'>
): boolean {
  return runs.some((run) =>
    occurrence.kind === 'chat'
      ? run.chatSessionId === occurrence.agentId
      : run.terminalPaneKey === occurrence.agentId
  )
}

/** The automation run, of any automation, whose chat or terminal this agent is; the deepest when several. */
export function owningRunOf(
  automations: readonly Pick<Automation, 'id'>[],
  runsOf: (automationId: string) => readonly AutomationRun[],
  occurrence: Pick<AgentOccurrence, 'kind' | 'agentId'>
): AutomationRun | null {
  let owner: AutomationRun | null = null
  for (const automation of automations) {
    for (const run of runsOf(automation.id)) {
      if (
        isOwnRunAgent([run], occurrence) &&
        (!owner || chainDepthOfRun(run) > chainDepthOfRun(owner))
      ) {
        owner = run
      }
    }
  }
  return owner
}

/** Whether any enabled bot automation listens for this event, so the source can skip its reads. */
export function wantsAgentEvent(automations: readonly Automation[], event: AgentEvent): boolean {
  return automations.some(
    (automation) =>
      automation.enabled &&
      automation.bot !== undefined &&
      (automation.on ?? []).some((rule) => isAgentTrigger(rule) && rule.event === event)
  )
}

/**
 * The starts an occurrence causes: one per enabled bot automation with a matching `agent.*` rule,
 * never one whose own run is this agent. An agent that is any automation's run carries that run's
 * chain one deeper, so automations waking each other stop at the depth limit like `automation.*`.
 */
export function agentEventStartsFor(input: {
  occurrence: AgentOccurrence
  automations: readonly Automation[]
  runsOf: (automationId: string) => readonly AutomationRun[]
  maxDepth: number
}): AgentEventStart[] {
  const { occurrence, automations, runsOf, maxDepth } = input
  const text = describeAgentOccurrence(occurrence)
  // Read once, and only when something matched: the chain of the run this agent is, if any.
  const chainOf = () => {
    const owner = owningRunOf(automations, runsOf, occurrence)
    const name = automations.find((entry) => entry.id === owner?.automationId)?.name
    return owner
      ? {
          chain: {
            automationId: owner.automationId,
            runId: owner.id,
            depth: chainDepthOfRun(owner) + 1
          },
          followed: name ?? owner.automationId
        }
      : {}
  }
  let lineage: ReturnType<typeof chainOf> | undefined
  return automations.flatMap((automation) => {
    const own = automation.bot
    if (!automation.enabled || !own) {
      return []
    }
    const rule = (automation.on ?? []).find(
      (entry): entry is AutomationAgentTrigger =>
        isAgentTrigger(entry) && matches(entry, occurrence, text, own.botId)
    )
    if (!rule || isOwnRunAgent(runsOf(automation.id), occurrence)) {
      return []
    }
    lineage ??= chainOf()
    const { chain, followed } = lineage
    const depth = chain?.depth ?? 0
    return [
      {
        automationId: automation.id,
        event: {
          triggerId: rule.id,
          source: 'agent',
          event: occurrence.event,
          key: agentEventKey(occurrence),
          occurredAt: occurrence.occurredAt,
          ...(occurrence.title ? { actor: occurrence.title } : {}),
          ...(occurrence.workspaceId ? { place: occurrence.workspaceId } : {}),
          ...(chain ? { chain } : {}),
          text
        } satisfies AutomationRunEvent,
        ...(depth > maxDepth
          ? {
              refusal: `Chain depth limit: this run would be ${depth} automation-started runs deep and the limit is ${maxDepth}. It followed an agent event from a run of "${followed}".`
            }
          : {})
      }
    ]
  })
}

/** Each automation's agent-event starts in the current minute; the ones over the cap are counted. */
export class AgentEventRateLimit {
  private readonly windows = new Map<string, { start: number; taken: number; dropped: number }>()

  constructor(
    private readonly perMinute = AGENT_EVENT_RUNS_PER_MINUTE,
    private readonly log: (line: string) => void = (line) => console.warn(line)
  ) {}

  /** True when the automation may start one more run now. */
  take(automationId: string, now: number): boolean {
    const window = this.windows.get(automationId)
    if (!window || now - window.start >= 60_000) {
      this.flush(automationId)
      this.windows.set(automationId, { start: now, taken: 1, dropped: 0 })
      return true
    }
    if (window.taken < this.perMinute) {
      window.taken += 1
      return true
    }
    window.dropped += 1
    if (window.dropped === 1) {
      this.log(
        `[automations] agent events for automation ${automationId} are over ${this.perMinute} runs a minute; dropping the rest of this minute`
      )
    }
    return false
  }

  /** Says how many of an automation's events the last minute dropped. */
  private flush(automationId: string): void {
    const dropped = this.windows.get(automationId)?.dropped ?? 0
    if (dropped > 0) {
      this.log(
        `[automations] dropped ${dropped} agent event${dropped === 1 ? '' : 's'} for automation ${automationId} over the cap of ${this.perMinute} a minute`
      )
    }
    this.windows.delete(automationId)
  }
}
