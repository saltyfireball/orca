// Fork: the chat host's idle sweep with Sleepers' "sleep now" (FORK.md "Sleepers") and the chat
// stall's tick (FORK.md "Chat stall"). Upstream's sweep file sits at max-lines, so these live in
// this subclass, which structured-agent-session-conversation-lifetime.ts builds in its place.
import {
  StructuredAgentSessionIdleSweep,
  type StructuredAgentSessionIdleSweepDeps
} from '../../native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep'
import { forkForcedSweep } from '../chat-stall/idle-sweep-stall-hooks'

export class ForkStructuredAgentSessionIdleSweep extends StructuredAgentSessionIdleSweep {
  constructor(deps: StructuredAgentSessionIdleSweepDeps) {
    super(deps)
    deps.attach?.(this)
  }

  /** Sweep one chat now with no idle window and no keep-awake; owed work still wins. */
  async sweepNow(sessionId: string): Promise<void> {
    if (!this.deps.isDisposed()) {
      await forkForcedSweep(this, sessionId, () => this.sweepSession(sessionId, 0))
    }
  }

  override start(): void {
    super.start()
    this.deps.attachStall?.(() => this.tick())
  }
}
