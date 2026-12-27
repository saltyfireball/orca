// Fork (BAD-1097, FORK.md "Agent event triggers"): the agent.* event source. It follows the chat
// host's turn-completion stream (a turn's end, a new prompt) and terminal agents' status-hook
// transitions, and starts each matching automation once per occurrence, on the same event path every
// trigger uses (its key dedupes a replay; the ledger keeps it across restarts and run retention).
// BAD-1126: every occurrence also lands in the feed (agent-event-feed.ts), whether or not an
// automation listens, and a limit that trips tells the automation's bot once.
import { isLimitOrSignInFailure } from '../../../shared/fork/automation-limit-hold'
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../../../shared/automation-agent-triggers'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'
import type { EventStartGate } from '../../automations/automation-trigger-runs'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  AGENT_EVENT_HOST_RUNS_PER_HOUR,
  AGENT_EVENT_REFUSAL_WORDS as REFUSAL_WORDS,
  AGENT_EVENT_STREAK_LIMIT,
  AgentEventRateLimit
} from './agent-event-limits'
import { agentEventTripNotice } from './agent-event-trip-notice'
import {
  AgentEventLedger,
  type AgentEventRefusalKind,
  type AgentEventTripKind
} from './agent-event-ledger'
import type { AgentEventFeed } from './agent-event-feed'
import { forkChatWorkspace } from '../workspace-folder/workspace-folder-path'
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
  'subscribeTurnCompletions' | 'readStatusSummary'
> & {
  reads: Pick<StructuredAgentSessionHost['reads'], 'approvalPrompt'>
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
  /** What bounds the starts, apart from run history; in memory only when not given. */
  ledger?: AgentEventLedger
  limit?: AgentEventRateLimit
  log?: (line: string) => void
  /** BAD-1126: where every occurrence is recorded for `orca agent events`. */
  feed?: AgentEventFeed
  /** BAD-1126: mails a bot Orca's notice; never throws. */
  mailBot?: (botId: string, notice: { subject: string; body: string }) => Promise<void>
}

export type AgentEventTerminalReads = {
  latestRow: (paneKey: string) => AgentStatusIpcPayload | null
  handleOf: (paneKey: string) => string | null
  /** BAD-1126: the workspace's folder on this computer. */
  folderOf?: (workspaceId: string) => string | null
}

const terminalOrcaSessionId = (id: string | null | undefined): string | null =>
  !id
    ? null
    : id.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
      ? id
      : `${ORCA_SESSION_ADDRESS_PREFIX}${id}`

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
  readonly ledger: AgentEventLedger
  /** Refusals since each limit last let a start through: `host`, or `<kind>:<automation id>`. */
  private readonly held = new Map<string, number>()

  constructor(private readonly deps: AgentEventSourceDeps) {
    this.limit = deps.limit ?? new AgentEventRateLimit()
    this.log = deps.log ?? ((line) => console.warn(line))
    this.ledger = deps.ledger ?? new AgentEventLedger(null)
  }

  private refusalOf(start: AgentEventStart, now: number): AgentEventRefusalKind | null {
    if (start.refusal) {
      return 'depth'
    }
    if (this.ledger.hostStarts(now) >= AGENT_EVENT_HOST_RUNS_PER_HOUR) {
      return 'host'
    }
    return this.ledger.streak(start.automationId) >= AGENT_EVENT_STREAK_LIMIT ? 'streak' : null
  }

  /** Counted in the ledger, never a run row, so refusals cannot evict real runs; logged once a trip. */
  private refuse(start: AgentEventStart, kind: AgentEventRefusalKind, now: number): void {
    this.ledger.refuse(start.automationId, start.event.key, kind, now)
    const scope = kind === 'host' ? 'host' : `${kind}:${start.automationId}`
    const count = (this.held.get(scope) ?? 0) + 1
    this.held.set(scope, count)
    if (count === 1) {
      const which = kind === 'host' ? '' : ` for automation ${start.automationId}`
      const why = kind === 'depth' ? ` (${start.refusal})` : ''
      this.log(
        `[automations] agent event starts${which} are over ${REFUSAL_WORDS[kind]}; refusing them${why}`
      )
    }
    if (kind !== 'depth') {
      this.noticeTrip(start.automationId, kind, now)
    }
  }

  /** Once per trip, persisted in the ledger: the automation's bot is told why its runs stopped. */
  private noticeTrip(automationId: string, kind: AgentEventTripKind, now: number): void {
    const automation = this.deps.automations().find((entry) => entry.id === automationId)
    const botId = automation?.bot?.botId
    if (!this.deps.mailBot || !botId || !this.ledger.tripNoticeDue(automationId, kind)) {
      return
    }
    this.ledger.noteTripNotice(automationId, kind, now)
    void this.deps
      .mailBot(botId, agentEventTripNotice(automation, kind))
      .catch((error: unknown) => {
        console.warn('[automations] could not tell the bot an agent event limit tripped:', error)
      })
  }

  /** A start went through: each limit that held its automation, or the host, says how many it refused. */
  private release(automationId: string): void {
    for (const kind of ['host', 'streak', 'depth'] as const) {
      const scope = kind === 'host' ? 'host' : `${kind}:${automationId}`
      const count = this.held.get(scope)
      if (count) {
        this.held.delete(scope)
        const which = kind === 'host' ? '' : ` for automation ${automationId}`
        this.log(
          `[automations] refused ${count} agent event start${count === 1 ? '' : 's'}${which} over ${REFUSAL_WORDS[kind]}`
        )
      }
    }
  }

  /**
   * Asked in the automation's lane once the event is new to run history (not a replay or a fold):
   * an occurrence the ledger already holds starts nothing; else the depth limit, the host cap and the
   * streak refuse it; else the ledger admits it and the event starts with its chain (the event path
   * drops any other source's chain).
   */
  private startGate(start: AgentEventStart): EventStartGate {
    return {
      reserve: async () => {
        const { automationId, event } = start
        if (this.ledger.seen(automationId, event.key)) {
          return { refused: true }
        }
        const now = this.deps.now()
        const refusal = this.refusalOf(start, now)
        if (refusal) {
          this.refuse(start, refusal, now)
          return { refused: true }
        }
        const admitted = this.ledger.admit(automationId, event.key, now)
        this.release(automationId)
        // BAD-1647: the admitted start is on disk before its run is created.
        await admitted
        return { event, runId: randomUUID() }
      },
      created: () => undefined
    }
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
                  : // BAD-1332: an error a usage limit or a sign-in caused is no news.
                    event.completion.outcome === 'failure' &&
                      !isLimitOrSignInFailure(event.completion.failure)
                    ? ('error' as const)
                    : null
            }
          : null
    // A Stop or a superseded turn is the person's doing, not news.
    if (!edge?.kind || !this.wants(edge.kind)) {
      return
    }
    const record = host.deps?.store.getConversation(edge.sessionId)
    const workspaceId = record?.location.workspaceId ?? null
    const workspace = record ? forkChatWorkspace(record) : null
    const summary = host.readStatusSummary(edge.sessionId)
    const failure =
      event.type === 'completion' ? (event.completion.failure?.detail?.text ?? null) : null
    const detail =
      edge.kind === 'question'
        ? promptText(
            (await host.reads.approvalPrompt(edge.sessionId, edge.id).catch(() => null))?.body
          )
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
      occurredAt: edge.at,
      turnId: event.type === 'completion' ? edge.id : null,
      workspacePath: workspace?.path ?? null
    })
  }

  /** The feed records every occurrence; without it only one an automation listens for is read. */
  private wants(event: AgentEvent): boolean {
    return this.deps.feed !== undefined || wantsAgentEvent(this.deps.automations(), event)
  }

  /** A terminal agent's hook transition; seeded and unchanged phases are not news. */
  async terminalChange(change: AgentPaneChange, reads: AgentEventTerminalReads): Promise<void> {
    if (change.kind !== 'moved' || !change.transition) {
      return
    }
    const event = TERMINAL_EVENTS[change.transition]
    if (!event || !this.wants(event)) {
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
      occurredAt: change.at,
      turnId: String(change.at),
      workspacePath: reads.folderOf?.(workspaceId) ?? null,
      orcaSessionId: terminalOrcaSessionId(row?.orcaSessionId)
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
      this.deps.feed?.append(occurrence, key)
    } catch (error) {
      console.warn('[automations] agent event feed failed:', error)
    }
    if (!wantsAgentEvent(this.deps.automations(), occurrence.event)) {
      return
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
        if (
          this.ledger.seen(start.automationId, start.event.key) ||
          !this.limit.take(start.automationId, this.deps.now())
        ) {
          continue
        }
        await this.deps
          .runForEvent(start.automationId, start.event, this.startGate(start))
          .catch((error: unknown) => {
            console.warn('[automations] agent event run failed to start:', error)
          })
      }
    } catch (error) {
      console.warn('[automations] agent event failed:', error)
    }
  }
}
