// Fork (BAD-1097, FORK.md "Agent event triggers"): the agent.* event source. It follows the chat
// host's turn-completion stream (a turn's end, a new prompt) and terminal agents' status-hook
// transitions, and starts each matching automation once per occurrence, on the same event path every
// trigger uses (its key dedupes a replay; run history keeps it across restarts).
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../../../shared/automation-agent-triggers'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/bot-homes'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'
import type { EventStartGate } from '../../automations/automation-trigger-runs'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  AGENT_EVENT_HOST_RUNS_PER_HOUR,
  AgentEventRateLimit,
  agentEventHostRefusal
} from './agent-event-limits'
import {
  agentEventKey,
  agentEventStartsFor,
  wantsAgentEvent,
  type AgentEventStart,
  type AgentOccurrence
} from './agent-event-starts'

const MAX_SEEN_KEYS = 512

export type AgentEventChatHost = Pick<
  StructuredAgentSessionHost,
  'subscribeTurnCompletions' | 'approvalPrompt' | 'readStatusSummary'
> & {
  deps?: { store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'> }
}

export type AgentEventSourceDeps = {
  automations: () => readonly Automation[]
  runsOf: (automationId: string) => readonly AutomationRun[]
  bots: () => readonly Pick<Bot, 'id' | 'name' | 'folderWorkspaceId'>[]
  runForEvent: (
    automationId: string,
    event: AutomationRunEvent,
    gate?: EventStartGate
  ) => Promise<unknown>
  /** The host's chain depth limit (forkAutomationChainMaxDepth). */
  maxDepth: () => number
  /** Who started an agent, so a run's workers and sub-chats carry its chain. */
  parentOf?: (agentId: string) => string | undefined
  now: () => number
  limit?: AgentEventRateLimit
  log?: (line: string) => void
}

export type AgentEventTerminalReads = {
  latestRow: (paneKey: string) => AgentStatusIpcPayload | null
  handleOf: (paneKey: string) => string | null
}

const TERMINAL_EVENTS: Record<string, AgentEvent> = {
  'turn-finished': 'finished',
  errored: 'error',
  'needs-input': 'question'
}

/** What a pending prompt asks, in its own words. */
function promptText(body: AgentJournalRenderItem['body'] | undefined): string | null {
  if (body?.kind === 'question') {
    const asked = body.questions?.map((entry) => entry.question).filter(Boolean)
    return (asked?.length ? asked.join('\n') : body.question) || null
  }
  if (body?.kind === 'approval') {
    return [`Permission: ${body.title}`, body.description].filter(Boolean).join('\n')
  }
  return null
}

export class AgentEventSource {
  private readonly seen = new Set<string>()
  private readonly limit: AgentEventRateLimit
  private readonly log: (line: string) => void
  /** Starts the host cap let through whose run is not in history yet. */
  private admitting = 0
  /** Starts the host cap refused since it last let one through. */
  private hostRefused = 0

  constructor(private readonly deps: AgentEventSourceDeps) {
    this.limit = deps.limit ?? new AgentEventRateLimit()
    this.log = deps.log ?? ((line) => console.warn(line))
  }

  private hostRefusal(): string | undefined {
    const refusal = agentEventHostRefusal(
      this.deps.automations(),
      this.deps.runsOf,
      this.deps.now(),
      this.admitting
    )
    if (refusal) {
      this.hostRefused += 1
      if (this.hostRefused === 1) {
        this.log(
          `[automations] agent event starts are over the host cap of ${AGENT_EVENT_HOST_RUNS_PER_HOUR} an hour; refusing them as skipped runs`
        )
      }
    } else if (this.hostRefused > 0) {
      this.log(
        `[automations] refused ${this.hostRefused} agent event start${this.hostRefused === 1 ? '' : 's'} over the host cap of ${AGENT_EVENT_HOST_RUNS_PER_HOUR} an hour`
      )
      this.hostRefused = 0
    }
    return refusal
  }

  /**
   * Asked in the automation's lane once the event is new (not a replay or a fold): the start's own
   * refusal, else the host cap, else the event with its chain (the event path drops any other
   * source's chain). Returns the gate and a release for a start that never reached its run.
   */
  private startGate(start: AgentEventStart): { gate: EventStartGate; release: () => void } {
    let held = false
    const release = () => {
      if (held) {
        held = false
        this.admitting -= 1
      }
    }
    const gate: EventStartGate = {
      reserve: async () => {
        const refusal = start.refusal ?? this.hostRefusal()
        if (refusal) {
          return { refused: true, skipped: refusal }
        }
        held = true
        this.admitting += 1
        return { event: start.event, runId: randomUUID() }
      },
      created: release
    }
    return { gate, release }
  }

  /** One chat's turn end or new prompt, as the host's turn-completion stream gives it. */
  async chatEvent(host: AgentEventChatHost, event: AgentSessionTurnCompletionEvent): Promise<void> {
    const edge =
      event.type === 'prompt'
        ? {
            sessionId: event.prompt.sessionId,
            id: event.prompt.promptId,
            at: event.prompt.raisedAt,
            kind: 'question' as const
          }
        : event.type === 'completion'
          ? {
              sessionId: event.completion.sessionId,
              id: event.completion.turnId,
              at: event.completion.completedAt,
              kind:
                event.completion.outcome === 'success'
                  ? ('finished' as const)
                  : event.completion.outcome === 'failure'
                    ? ('error' as const)
                    : null
            }
          : null
    // A Stop or a superseded turn is the person's doing, not news.
    if (!edge?.kind || !wantsAgentEvent(this.deps.automations(), edge.kind)) {
      return
    }
    const record = host.deps?.store.getConversation(edge.sessionId)
    const workspaceId = record?.location.workspaceId ?? null
    const summary = host.readStatusSummary(edge.sessionId)
    const failure =
      event.type === 'completion' ? (event.completion.failure?.detail?.text ?? null) : null
    const detail =
      edge.kind === 'question'
        ? promptText((await host.approvalPrompt(edge.sessionId, edge.id).catch(() => null))?.body)
        : edge.kind === 'error'
          ? (failure ?? summary?.lastAssistantMessage ?? null)
          : (summary?.lastAssistantMessage ?? null)
    await this.deliver({
      event: edge.kind,
      kind: 'chat',
      agentId: edge.sessionId,
      occurrenceId: edge.id,
      title: record?.conversationName ?? null,
      workspaceId,
      bot: this.botOf(workspaceId),
      detail,
      occurredAt: edge.at
    })
  }

  /** A terminal agent's hook transition; seeded and unchanged phases are not news. */
  async terminalChange(change: AgentPaneChange, reads: AgentEventTerminalReads): Promise<void> {
    if (change.kind !== 'moved' || !change.transition) {
      return
    }
    const event = TERMINAL_EVENTS[change.transition]
    if (!event || !wantsAgentEvent(this.deps.automations(), event)) {
      return
    }
    const row = reads.latestRow(change.paneKey)
    const workspaceId = change.workspace.worktreeId
    await this.deliver({
      event,
      kind: 'terminal',
      agentId: change.paneKey,
      occurrenceId: String(change.at),
      title: row?.agentType ?? null,
      workspaceId,
      bot: this.botOf(workspaceId),
      detail: row?.lastAssistantMessage ?? null,
      terminalHandle: reads.handleOf(change.paneKey),
      occurredAt: change.at
    })
  }

  private botOf(workspaceId: string | null): { id: string; name: string } | null {
    const bot = botOfHomeWorkspace(this.deps.bots(), workspaceId)
    return bot ? { id: bot.id, name: bot.name } : null
  }

  /** Starts each matching automation once; never throws. */
  async deliver(occurrence: AgentOccurrence): Promise<void> {
    const key = agentEventKey(occurrence)
    if (this.seen.has(key)) {
      return
    }
    this.seen.add(key)
    if (this.seen.size > MAX_SEEN_KEYS) {
      this.seen.delete(this.seen.values().next().value ?? '')
    }
    try {
      const starts = agentEventStartsFor({
        occurrence,
        automations: this.deps.automations(),
        runsOf: this.deps.runsOf,
        maxDepth: this.deps.maxDepth(),
        parentOf: this.deps.parentOf
      })
      for (const start of starts) {
        if (!this.limit.take(start.automationId, this.deps.now())) {
          continue
        }
        const { gate, release } = this.startGate(start)
        await this.deps
          .runForEvent(start.automationId, start.event, gate)
          .catch((error: unknown) => {
            console.warn('[automations] agent event run failed to start:', error)
          })
          .finally(release)
      }
    } catch (error) {
      console.warn('[automations] agent event failed:', error)
    }
  }
}
