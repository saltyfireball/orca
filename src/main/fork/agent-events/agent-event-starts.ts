// Fork (BAD-1097, FORK.md "Agent event triggers"): which automations an agent's finish, question or
// error starts. Pure; the source hands each start to the event path every trigger uses.
import {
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
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { inlineUntrusted } from '../../../shared/quoted-text-fence'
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
  /** BAD-1126, for the feed: the turn that ended (null for a question), the workspace's folder
   *  here, and a terminal agent's Orca session ID. */
  turnId?: string | null
  workspacePath?: string | null
  orcaSessionId?: string | null
}

export type AgentEventStart = {
  automationId: string
  event: AutomationRunEvent
  /** Set when the chain depth limit stops this start: the log line saying why. */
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

/** The agent's title on one line, so it cannot pose as a line of its own. */
const occurrenceTitle = (occurrence: Pick<AgentOccurrence, 'title'>): string | null =>
  (occurrence.title && inlineUntrusted(occurrence.title)) || null

export function describeAgentOccurrence(occurrence: AgentOccurrence): string {
  const { kind, detail, event } = occurrence
  const title = occurrenceTitle(occurrence)
  const who = kind === 'chat' ? 'Agent chat' : 'Terminal agent'
  const clipped =
    detail &&
    (event === 'finished' ? detail.slice(-MAX_DETAIL_CHARS) : detail.slice(0, MAX_DETAIL_CHARS))
  return [
    `${who}${title ? ` "${title}"` : ''} ${STATE_WORDS[event]}.`,
    kind === 'chat'
      ? `Orca session: ${ORCA_SESSION_ADDRESS_PREFIX}${occurrence.agentId}`
      : `Terminal: ${occurrence.terminalHandle ?? occurrence.agentId}`,
    ...(occurrence.workspaceId ? [`Workspace: ${inlineUntrusted(occurrence.workspaceId)}`] : []),
    ...(occurrence.bot ? [`Bot: ${inlineUntrusted(occurrence.bot.name)}`] : []),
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

/** How far up a chain of starters lineage is followed; a cycle in the links stops sooner. */
const MAX_LINEAGE_STEPS = 16
/** A run's own turn end can be recorded a moment after the run is marked done. */
const RUN_END_GRACE_MS = 10_000
/** The agent, then who started it, and so on up: a run's workers and sub-chats lead to its agent. */
export function agentLineage(
  agentId: string,
  parentOf: ((id: string) => string | undefined) | undefined
): string[] {
  const lineage = [agentId]
  let parent = parentOf?.(agentId)
  while (parent && !lineage.includes(parent) && lineage.length <= MAX_LINEAGE_STEPS) {
    lineage.push(parent)
    parent = parentOf?.(parent)
  }
  return lineage
}

const runStartOf = (run: AutomationRun): number =>
  run.launchedAt ?? run.dispatchedAt ?? run.startedAt ?? run.createdAt

/** Whether the run was this agent's work at `at`: started by then and, once done, not long before. */
function runCovers(run: AutomationRun, at: number, openEnded: boolean): boolean {
  const start = runStartOf(run)
  if (start > at || run.status.startsWith('skipped')) {
    return false
  }
  if (openEnded || !isFinalAutomationRunStatus(run.status)) {
    return true
  }
  const end = Math.max(start, run.outputSnapshot?.capturedAt ?? run.usage?.collectedAt ?? start)
  return at <= end + RUN_END_GRACE_MS
}

/**
 * The automation run, of any automation, this occurrence belongs to: on the agent itself, the
 * latest run whose window holds the moment (a reused chat's later person turn is not that run's);
 * else on the nearest starter up its lineage, the latest run begun by then (its worker may finish
 * after the run did).
 */
export function owningRunOf(
  automations: readonly Pick<Automation, 'id'>[],
  runsOf: (automationId: string) => readonly AutomationRun[],
  occurrence: Pick<AgentOccurrence, 'agentId' | 'occurredAt'>,
  lineage: readonly string[] = [occurrence.agentId]
): AutomationRun | null {
  const runs = automations.flatMap((automation) => runsOf(automation.id))
  for (const [index, id] of lineage.entries()) {
    let owner: AutomationRun | null = null
    for (const run of runs) {
      if (
        (run.chatSessionId === id || run.terminalPaneKey === id) &&
        runCovers(run, occurrence.occurredAt, index > 0) &&
        (!owner || runStartOf(run) > runStartOf(owner))
      ) {
        owner = run
      }
    }
    if (owner) {
      return owner
    }
  }
  return null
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
 * never one whose own run is this agent. An agent that is, or was started by, any automation's run
 * carries that run's chain one deeper, so automations waking each other stop at the depth limit
 * like `automation.*`; the source applies the ledger's streak backstop, for what lineage cannot
 * see, and the host-wide cap.
 */
export function agentEventStartsFor(input: {
  occurrence: AgentOccurrence
  automations: readonly Automation[]
  runsOf: (automationId: string) => readonly AutomationRun[]
  maxDepth: number
  /** Who started an agent (a chat session id or pane key), for a run's workers and sub-chats. */
  parentOf?: (agentId: string) => string | undefined
}): AgentEventStart[] {
  const { occurrence, automations, runsOf, maxDepth, parentOf } = input
  const text = describeAgentOccurrence(occurrence)
  const actor = occurrenceTitle(occurrence)
  // Read once, and only when something matched: the chain of the run this agent is, if any.
  const chainOf = () => {
    const lineage = agentLineage(occurrence.agentId, parentOf)
    const owner = owningRunOf(automations, runsOf, occurrence, lineage)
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
  let chained: ReturnType<typeof chainOf> | undefined
  return automations.flatMap((automation) => {
    const own = automation.bot
    if (!automation.enabled || !own) {
      return []
    }
    const rule = (automation.on ?? []).find(
      (entry): entry is AutomationAgentTrigger =>
        isAgentTrigger(entry) && matches(entry, occurrence, text, own.botId)
    )
    const ownRuns = runsOf(automation.id)
    if (!rule || isOwnRunAgent(ownRuns, occurrence)) {
      return []
    }
    chained ??= chainOf()
    const { chain, followed } = chained
    const depth = chain?.depth ?? 0
    const refusal =
      depth > maxDepth
        ? `Chain depth limit: this run would be ${depth} automation-started runs deep and the limit is ${maxDepth}. It followed an agent event from a run of "${followed}".`
        : undefined
    return [
      {
        automationId: automation.id,
        event: {
          triggerId: rule.id,
          source: 'agent',
          event: occurrence.event,
          key: agentEventKey(occurrence),
          occurredAt: occurrence.occurredAt,
          ...(actor ? { actor } : {}),
          ...(occurrence.workspaceId ? { place: occurrence.workspaceId } : {}),
          ...(chain ? { chain } : {}),
          text
        } satisfies AutomationRunEvent,
        ...(refusal ? { refusal } : {})
      }
    ]
  })
}
