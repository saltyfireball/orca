// Agent guards (FORK.md, SLRM-2385): the rules, with the clock, the chat host, the terminals, the
// ledger and the saved records all passed in. The service wires it to this process.
// - Loop: each finished tool call goes through `stepAgentGuardLoop`. `warn` sends the fixed note
//   once per episode (recorded only once delivered); `pause` interrupts the agent, records the
//   pause, lists it in the Decision inbox and tells the notify targets. A warning Pause all held
//   (BAD-818) goes once at resume-all.
// - Spend: at each turn end of a chat with a cap, its estimated spend since the cap began (or
//   since its last resume) is read; at or past the cap the chat is paused there, between turns.
// - A run nobody attends (BAD-2219): an automation's run is checked on each usage update inside its
//   turn, and stopped there past a cap of its automation or the time limit of a run.
// - Held: a paused chat that starts a turn another agent asked for (mail) is stopped at once; a
//   turn a person started lifts the pause. A paused terminal agent is left as the interrupt left it.
import {
  agentGuardLabel,
  newAgentGuardLoopTrack,
  stepAgentGuardLoop,
  type AgentGuardEntry,
  type AgentGuardLoopTrack,
  type AgentGuardToolCall
} from '../../../shared/fork/agent-guards'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { newestUserMessageSource, takeChatToolCalls } from './agent-guards-chat-calls'
import {
  buildAgentGuardEntries,
  pausedAgentGuardEntry,
  roundUsd,
  type AgentGuardWarned
} from './agent-guards-entries'
import { enforceAgentGuardSpend, type AgentGuardEnforceHost } from './agent-guards-enforce'
import { cutAutomationRun } from './agent-guards-run-cut'
import { agentGuardWarnings, type AgentGuardWarnings } from './agent-guards-warning'
import { AgentGuardLimits } from './agent-guards-limits'
import { AgentGuardOwedStops } from './agent-guards-owed-stops'
import {
  AgentGuardLanes,
  type AgentGuardAgentMeta,
  type AgentGuardChatRow,
  type AgentGuardEngineDeps
} from './agent-guards-types'
import {
  pruneAgentGuardRecords,
  type AgentGuardPause,
  type AgentGuardRecord
} from './agent-guards-state'

export type {
  AgentGuardAgentMeta,
  AgentGuardChatRow,
  AgentGuardEngineDeps,
  AgentGuardSpend
} from './agent-guards-types'

const BARE_CHAT: AgentGuardAgentMeta = { kind: 'chat', agent: '', title: '', worktreeId: null }

export class AgentGuardEngine {
  private readonly tracks = new Map<string, AgentGuardLoopTrack>()
  private readonly warned = new Map<string, AgentGuardWarned>()
  private readonly seen = new Map<string, Set<string>>()
  private readonly meta = new Map<string, AgentGuardAgentMeta>()
  private readonly lanes = new AgentGuardLanes()
  private readonly warnings: AgentGuardWarnings
  /** BAD-2095: paused terminal agents whose Esc is still to be pressed. */
  readonly owedStops: AgentGuardOwedStops
  /** The caps that cover each agent: Run caps and automation caps are read and set here. */
  readonly caps: AgentGuardLimits

  constructor(private readonly deps: AgentGuardEngineDeps) {
    this.caps = new AgentGuardLimits(
      deps,
      (id, meta) => this.record(id, meta ?? this.metaOf(id)),
      (id) => this.metaOf(id)
    )
    this.owedStops = new AgentGuardOwedStops(deps, this.lanes, this.meta)
    this.warnings = agentGuardWarnings(
      deps,
      this.warned,
      (id, task) => this.lane(id, task),
      (id) => (this.deps.settings().loop && !this.isPaused(id) ? this.tracks.get(id) : undefined)
    )
  }

  /** The ids the fork's automatic senders leave alone. */
  heldIds(): string[] {
    return [...this.deps.records].filter(([, record]) => record.paused).map(([id]) => id)
  }

  /** True when some agent has a cap or an automation of its own, which apply with the default caps off. */
  hasOwnCaps(): boolean {
    return [...this.deps.records.values()].some(
      (record) =>
        record.capUsd !== undefined ||
        record.runCapUsd !== undefined ||
        record.automationId !== undefined
    )
  }

  isPaused(id: string): boolean {
    return Boolean(this.deps.records.get(id)?.paused)
  }

  /** What is known of an agent, its names cleaned; a bare chat when nothing is. */
  private metaOf(id: string): AgentGuardAgentMeta {
    return this.meta.get(id) ?? BARE_CHAT
  }

  noteMeta(id: string, raw: AgentGuardAgentMeta): void {
    // Titles come from prompts and conversation names: no control characters reach a terminal.
    const meta = {
      ...raw,
      agent: agentGuardLabel(raw.agent, 40),
      title: agentGuardLabel(raw.title)
    }
    this.meta.set(id, meta)
    const record = this.deps.records.get(id)
    if (record) {
      Object.assign(record, { title: meta.title, worktreeId: meta.worktreeId })
    }
  }

  /** One agent at a time, in order: a burst of hook posts never races itself. */
  private lane(id: string, task: () => Promise<void>): Promise<void> {
    return this.lanes.run(id, task)
  }

  /** A finished tool call of one agent. */
  observe(id: string, meta: AgentGuardAgentMeta, call: AgentGuardToolCall): Promise<void> {
    this.noteMeta(id, meta)
    const clean = this.metaOf(id)
    return this.lane(id, () => this.step(id, clean, call))
  }

  private async step(
    id: string,
    meta: AgentGuardAgentMeta,
    call: AgentGuardToolCall
  ): Promise<void> {
    const settings = this.deps.settings()
    if (!settings.loop || this.isPaused(id)) {
      return
    }
    let track = this.tracks.get(id)
    if (!track) {
      track = newAgentGuardLoopTrack()
      this.tracks.set(id, track)
    }
    const hadWarning = track.warned !== null
    const action = stepAgentGuardLoop(track, call, settings)
    if (hadWarning && track.warned === null) {
      // Progress ended the episode.
      this.warned.delete(id)
      this.deps.changed()
    }
    if (action.kind === 'warn') {
      await this.warnings.send(id, meta, track, action)
      return
    }
    if (action.kind === 'pause') {
      const interrupted =
        meta.kind === 'chat'
          ? (this.deps.ports.chatInTurn(id) ?? false) && (await this.deps.ports.stopChat(id))
          : await this.deps.ports.stopTerminal(id, meta.agent)
      this.tracks.delete(id)
      this.warned.delete(id)
      await this.pause(id, meta, {
        reason: 'loop',
        at: this.deps.now(),
        repeats: action.count,
        tool: agentGuardLabel(action.tool),
        ...(interrupted || meta.kind === 'chat' ? {} : { notInterrupted: true })
      })
      return
    }
    const shown = this.warned.get(id)
    if (shown && track.warned) {
      shown.repeats = Math.max(shown.repeats, track.runs[track.warned.signature] ?? 0)
    }
  }

  private record(id: string, meta: AgentGuardAgentMeta): AgentGuardRecord {
    let record = this.deps.records.get(id)
    if (!record) {
      record = { ...meta, at: this.deps.now() }
      this.deps.records.set(id, record)
    }
    return record
  }

  private async pause(
    id: string,
    meta: AgentGuardAgentMeta,
    pause: AgentGuardPause
  ): Promise<void> {
    const record = this.record(id, meta)
    record.paused = pause
    this.owedStops.note(id, pause)
    record.at = this.deps.now()
    await this.deps.save()
    this.deps.changed()
    const entry = pausedAgentGuardEntry(id, record)
    if (entry && this.deps.settings().notify) {
      this.deps.notify(entry)
    }
  }

  /** A native chat's newest rows: its new finished tool calls, and a held chat's new turn. */
  async sweepChat(row: AgentGuardChatRow): Promise<void> {
    this.noteMeta(row.sessionId, row)
    const id = row.sessionId
    const paused = this.isPaused(id)
    if (!row.working) {
      if (!paused) {
        await this.lane(id, () => this.checkSpend(id))
      }
      return
    }
    if (!this.deps.settings().loop && !paused) {
      return
    }
    await this.lane(id, async () => {
      const items = await this.deps.ports.chatTail(id)
      if (this.isPaused(id)) {
        await this.heldTurn(id, items)
        return
      }
      let seen = this.seen.get(id)
      if (!seen) {
        seen = new Set()
        this.seen.set(id, seen)
      }
      for (const call of takeChatToolCalls(items, seen, this.deps.startedAt)) {
        await this.step(id, this.metaOf(id), call)
        if (this.isPaused(id)) {
          return
        }
      }
    })
  }

  /** The ledger saw a turn start or end in a chat it counts. */
  onTurn(sessionId: string, phase: 'start' | 'end' | 'usage'): Promise<void> {
    if (phase === 'usage') {
      return this.checkRun(sessionId, false)
    }
    return this.lane(sessionId, async () => {
      if (phase === 'end') {
        if (!this.isPaused(sessionId)) {
          await this.checkSpend(sessionId)
        }
        return
      }
      if (this.isPaused(sessionId)) {
        await this.heldTurn(sessionId, await this.deps.ports.chatTail(sessionId))
      }
    })
  }

  /** A paused chat in a turn: a person's turn lifts the pause, another agent's is stopped. */
  private async heldTurn(
    sessionId: string,
    items: readonly AgentJournalRenderItem[]
  ): Promise<void> {
    const source = this.deps.ports.chatInTurn(sessionId) ? newestUserMessageSource(items) : null
    if (source === 'person') {
      await this.resume(sessionId)
    } else if (source === 'agent') {
      await this.deps.ports.stopChat(sessionId)
    }
  }

  /** Between turns: pause a chat whose spend reached a cap that covers it. */
  private async checkSpend(sessionId: string): Promise<void> {
    if (!this.deps.ports.chatInTurn(sessionId)) {
      await this.enforceSpend(sessionId, false)
    }
  }

  /** A terminal agent finished a tool call: read its transcript, and stop it past a cap. */
  observeTerminalSpend(id: string, meta: AgentGuardAgentMeta): Promise<void> {
    this.noteMeta(id, meta)
    return this.lane(id, async () => {
      await this.deps.refreshSpend?.(id)
      if (!this.isPaused(id)) {
        await this.enforceSpend(id, true)
      }
    })
  }

  private enforceHost(): AgentGuardEnforceHost {
    return {
      deps: this.deps,
      caps: this.caps,
      isPaused: (member) => this.isPaused(member),
      metaOf: (member) => this.metaOf(member),
      lane: (member, task) => this.lane(member, task),
      pause: (member, meta, pause) => this.pause(member, meta, pause)
    }
  }

  private enforceSpend(id: string, interrupt: boolean): Promise<void> {
    return enforceAgentGuardSpend(this.enforceHost(), id, interrupt)
  }

  /** The agents automations started here (BAD-2219). */
  automationAgents(): string[] {
    return [...this.deps.records].filter(([, record]) => record.automationId).map(([id]) => id)
  }

  /** BAD-2219: stops an automation's run inside its turn, past a cap or (`time`) its time limit. */
  checkRun(id: string, time: boolean): Promise<void> {
    const automationId = this.deps.records.get(id)?.automationId
    return automationId && !this.isPaused(id)
      ? this.lane(id, () => cutAutomationRun(this.enforceHost(), id, automationId, time))
      : Promise.resolve()
  }

  /** An automation started this agent: its automation caps cover it from now (BAD-679). */
  noteAutomation(
    id: string,
    kind: 'chat' | 'terminal',
    automationId: string,
    reused = false
  ): Promise<void> {
    return this.caps.noteAutomation(id, automationId, { ...this.metaOf(id), kind }, reused)
  }

  /** Lift a pause. A chat's spend counts again from now. */
  async resume(id: string): Promise<'resumed' | 'not-paused'> {
    const record = this.deps.records.get(id)
    if (!record?.paused) {
      return 'not-paused'
    }
    const scope = record.paused.scope
    delete record.paused
    this.owedStops.drop(id)
    record.at = this.deps.now()
    const total = this.deps.spend(id).totalUsd
    if (total !== null) {
      record.baselineUsd = roundUsd(total)
    }
    this.caps.setBaseline(id, record, scope, (member) => this.metaOf(member))
    this.tracks.delete(id)
    this.warned.delete(id)
    pruneAgentGuardRecords(this.deps.records, this.deps.now())
    await this.deps.save()
    this.deps.changed()
    return 'resumed'
  }

  /** A chat's own cap; 0 drops it so the default applies again. Its spend counts from now. */
  setCap(sessionId: string, usd: number): Promise<{ capUsd: number | null; spentUsd: number }> {
    return this.caps.setChatCap(sessionId, usd, this.metaOf(sessionId))
  }

  /** Paused and warned agents, then chats with a cap, oldest first within each. */
  entries(): AgentGuardEntry[] {
    return buildAgentGuardEntries({
      records: this.deps.records,
      warned: this.warned,
      meta: this.meta,
      limits: (id) => this.caps.of(id).limits
    })
  }

  /** Forget the loop watch of agents no longer listed (closed panes, ended chats). */
  forgetMissing(liveIds: ReadonlySet<string>): void {
    for (const id of [...this.tracks.keys(), ...this.seen.keys(), ...this.meta.keys()]) {
      if (!liveIds.has(id) && !this.deps.records.get(id)?.paused) {
        this.tracks.delete(id)
        this.seen.delete(id)
        this.meta.delete(id)
        if (this.warned.delete(id)) {
          this.deps.changed()
        }
      }
    }
  }
}
