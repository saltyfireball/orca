// Fork (BAD-1097, FORK.md "Agent event triggers"): the limits on agent-event starts, so their
// total is bounded whatever lineage sees: the per-automation streak and the host-wide hour, counted
// in the ledger (agent-event-ledger.ts), and the per-automation minute.
import { AGENT_EVENT_RUNS_PER_MINUTE } from '../../../shared/automation-agent-triggers'
import type { AgentEventRefusalKind } from './agent-event-ledger'

/** Backstop: an automation whose last this many starts were agent events, with no person's run between, refuses the next. */
export const AGENT_EVENT_STREAK_LIMIT = 20
/** Host-wide: agent-event runs started across every automation in the last hour. */
export const AGENT_EVENT_HOST_RUNS_PER_HOUR = 60

/** Which limit refused a start, for the log lines and the bot's notice. */
export const AGENT_EVENT_REFUSAL_WORDS: Record<AgentEventRefusalKind, string> = {
  host: `the host cap of ${AGENT_EVENT_HOST_RUNS_PER_HOUR} agent-event runs an hour across all automations`,
  streak: `the streak limit of ${AGENT_EVENT_STREAK_LIMIT} agent-event runs in a row with no person's run between`,
  depth: 'the chain depth limit'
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
