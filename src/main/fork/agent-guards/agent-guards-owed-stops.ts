// Agent guards (FORK.md, BAD-2095): paused terminal agents whose Esc was held back, because a dialog
// or anything else Orca's own Stop refuses was on screen. Each is tried again while its turn lasts:
// at its next finished tool call and on every sweep. In memory: after a restart nothing proves that
// the turn is still the one the guard stopped.
import { normalizeHookEventName } from '../../../shared/agent-hook-listener/provider-event-names'
import type { AgentGuardPause } from './agent-guards-state'
import type {
  AgentGuardAgentMeta,
  AgentGuardEngineDeps,
  AgentGuardLanes
} from './agent-guards-types'

/** held: something still refuses the key. over: the turn ended or the terminal is gone. */
export type AgentGuardStopRetry = 'stopped' | 'held' | 'over'

// Once a turn ends or a new prompt goes in, the Esc would stop work the guard never judged.
const TURN_EDGES = new Set([
  'stop',
  'stop_failure',
  'stop_cancelled',
  'turn_end',
  'session_end',
  'user_prompt_submit'
])

export class AgentGuardOwedStops {
  private readonly owed = new Set<string>()

  constructor(
    private readonly deps: Pick<AgentGuardEngineDeps, 'records' | 'ports' | 'save' | 'changed'>,
    private readonly lanes: AgentGuardLanes,
    private readonly meta: ReadonlyMap<string, AgentGuardAgentMeta>
  ) {}

  note(paneKey: string, pause: AgentGuardPause): void {
    if (pause.notInterrupted) {
      this.owed.add(paneKey)
    }
  }

  has(paneKey: string): boolean {
    return this.owed.has(paneKey)
  }

  drop(paneKey: string): void {
    this.owed.delete(paneKey)
  }

  ids(): string[] {
    return [...this.owed]
  }

  noteHook(paneKey: string, eventName: unknown): void {
    if (this.owed.has(paneKey) && TURN_EDGES.has(normalizeHookEventName(eventName))) {
      this.owed.delete(paneKey)
    }
  }

  /** Presses the held Esc once nothing refuses it. */
  retry(paneKey: string): Promise<void> {
    return this.lanes.run(paneKey, async () => {
      const paused = this.deps.records.get(paneKey)?.paused
      if (!paused || !this.owed.has(paneKey)) {
        return
      }
      const agent = this.meta.get(paneKey)?.agent ?? ''
      const outcome = await this.deps.ports.retryStopTerminal(paneKey, agent)
      if (outcome === 'held') {
        return
      }
      this.owed.delete(paneKey)
      if (outcome === 'stopped') {
        delete paused.notInterrupted
        await this.deps.save()
        this.deps.changed()
      }
    })
  }
}
