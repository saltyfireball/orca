// Fork (BAD-1097, FORK.md "Agent event triggers"): the limits on agent-event starts, so their
// total is bounded whatever lineage sees: the per-automation streak, the host-wide hour and the
// per-automation minute.
import { AGENT_EVENT_RUNS_PER_MINUTE } from '../../../shared/automation-agent-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'

/** Backstop: an automation whose last this many counted runs were all agent events refuses the next. */
export const AGENT_EVENT_STREAK_LIMIT = 20
/** Host-wide: agent-event runs started across every automation in the last hour. */
export const AGENT_EVENT_HOST_RUNS_PER_HOUR = 60
const HOUR_MS = 60 * 60_000
const STREAK_REFUSAL = 'Agent event streak limit'

const isAgentEventRun = (run: AutomationRun): boolean =>
  run.trigger === 'event' && run.event?.source === 'agent'

const isSkipped = (run: AutomationRun): boolean => run.status.startsWith('skipped')

/**
 * The backstop no lineage gap or slow cycle gets past, with no time window: the automation's last
 * runs were all agent events. A schedule tick neither counts nor breaks the streak; a run a person
 * started or another event kind did breaks it. Skipped runs are no runs, except this refusal's own,
 * so retention pruning the runs that tripped it does not lift it.
 */
export function agentEventStreakRefusal(runs: readonly AutomationRun[]): string | undefined {
  const recent = runs
    .filter(
      (run) =>
        run.trigger !== 'scheduled' &&
        (!isSkipped(run) || run.error?.startsWith(STREAK_REFUSAL) === true)
    )
    .toSorted((a, b) => b.createdAt - a.createdAt)
    .slice(0, AGENT_EVENT_STREAK_LIMIT)
  if (recent.length < AGENT_EVENT_STREAK_LIMIT || !recent.every(isAgentEventRun)) {
    return undefined
  }
  return `${STREAK_REFUSAL}: the last ${AGENT_EVENT_STREAK_LIMIT} runs of this automation were all started by agent events. Run it by hand, or let a person's message or another event kind start it, to start counting again.`
}

/** The host-wide cap: agent-event runs started in the last hour across every automation here. */
export function agentEventHostRefusal(
  automations: readonly Pick<Automation, 'id'>[],
  runsOf: (automationId: string) => readonly AutomationRun[],
  now: number,
  pending = 0
): string | undefined {
  let started = pending
  for (const automation of automations) {
    for (const run of runsOf(automation.id)) {
      if (
        isAgentEventRun(run) &&
        !isSkipped(run) &&
        run.createdAt <= now &&
        now - run.createdAt < HOUR_MS
      ) {
        started += 1
      }
    }
  }
  return started >= AGENT_EVENT_HOST_RUNS_PER_HOUR
    ? `Agent event host limit: ${started} agent-event runs started on this computer in the last hour, across all automations, and the limit is ${AGENT_EVENT_HOST_RUNS_PER_HOUR}.`
    : undefined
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
