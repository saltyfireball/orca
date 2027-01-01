import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'
import {
  agentComposerHoldsUnsentText,
  providerScreenHoldsUnsentText
} from './agent-composer-unsent-text'
import type { TerminalScreens } from '../output/terminal-screens'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'
import type { AntigravityMailGuard } from '../wait/antigravity-mail-guard'
import { waitForAgentPromptDelay } from './agent-prompt-signals'

/** How long a prompt waits for a terminal's screen to be whole and current before it is refused. */
const BOX_READ_WAIT_MS = 5_000
const BOX_READ_RETRY_MS = 100

type UnsentComposerTextHost = {
  hasModel(ptyId: string): boolean
  /** Whether the terminal's owner can be asked for its screen when main holds only part of it. */
  ownerGivesScreen(ptyId: string): boolean
  prefersProvider(ptyId: string): boolean
  getOutputSequence(ptyId: string): number
  getPaneAgent(ptyId: string): TerminalAgent | null
  getLastDrivingInputAt(ptyId: string): number | null
}

/** Whether an agent's composer still holds text a person typed and has not sent. */
export class UnsentComposerText {
  constructor(
    private readonly host: UnsentComposerTextHost,
    private readonly screens: TerminalScreens,
    private readonly trustedScreens: TrustedTerminalScreens,
    private readonly mailGuard: AntigravityMailGuard
  ) {}

  providerScreenHasDraft(ptyId: string, agent: TerminalAgent | null): boolean {
    if (!this.host.prefersProvider(ptyId)) {
      return false
    }
    const isAntigravity = this.mailGuard.isTarget(ptyId, agent)
    return providerVisibleScreenHasComposerDraft(
      this.screens.currentProviderFrame(ptyId),
      agent,
      isAntigravity,
      isAntigravity || this.host.getLastDrivingInputAt(ptyId) !== null
    )
  }

  /** Whether a restart would discard text the person typed; null when no current screen can tell. */
  private readNow(ptyId: string): boolean | null {
    const isAntigravity = this.mailGuard.isTarget(ptyId)
    if (this.host.prefersProvider(ptyId) || !this.host.hasModel(ptyId)) {
      return providerScreenHoldsUnsentText(
        this.screens.currentProviderFrame(ptyId),
        this.host.getPaneAgent(ptyId),
        isAntigravity
      )
    }
    const state = this.screens.wholeModel(ptyId)
    if (
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.outputSequence < this.host.getOutputSequence(ptyId) ||
      state.emulator.isSynchronizedOutput
    ) {
      return null
    }
    return agentComposerHoldsUnsentText(
      state.emulator.getCursorLineContext(),
      isAntigravity ? 'antigravity' : this.host.getPaneAgent(ptyId)
    )
  }

  /** Unsent text shown right now; false while the screen is behind its output. */
  isHeld(ptyId: string): boolean {
    return this.readNow(ptyId) === true
  }

  /** Fork (BAD-2348): waits until a draft in the box would show on the screen Orca holds; false when that
   *  never came. True where no screen can ever come, or a prompt there would never be sent. */
  async waitUntilReadable(ptyId: string, signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + BOX_READ_WAIT_MS
    while (!this.isReadable(ptyId)) {
      await this.read(ptyId)
      if (this.isReadable(ptyId)) {
        return true
      }
      if (Date.now() >= deadline) {
        return false
      }
      await waitForAgentPromptDelay(BOX_READ_RETRY_MS, signal)
    }
    return true
  }

  private isReadable(ptyId: string): boolean {
    if (this.host.prefersProvider(ptyId) || !this.host.hasModel(ptyId)) {
      return this.screens.currentProviderFrame(ptyId) !== null || !this.host.ownerGivesScreen(ptyId)
    }
    const state = this.screens.wholeModel(ptyId)
    // Why a resized grid counts: an agent that never repaints would otherwise never get text again.
    return (
      state !== null &&
      state.outputSequence >= this.host.getOutputSequence(ptyId) &&
      !state.emulator.isSynchronizedOutput
    )
  }

  /** `readNow` once the screen has caught up with its output. */
  async read(ptyId: string): Promise<boolean | null> {
    try {
      await this.trustedScreens.catchUp(ptyId)
      // Why: after a relaunch only the provider has the screen of a terminal nothing has shown yet.
      if (!this.host.hasModel(ptyId) && this.readNow(ptyId) === null) {
        await this.screens.captureProviderFrame(ptyId)
      }
      return this.readNow(ptyId)
    } catch {
      return null
    }
  }
}
