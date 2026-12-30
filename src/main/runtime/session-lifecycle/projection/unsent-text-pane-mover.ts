import type { AgentHeldForUnsentTextEvent } from '#shared/agent-accounts/usage-limited-switch'
import { AutomaticPaneMover, UNSENT_INPUT, type AutomaticPaneMoveDeps } from './automatic-pane-move'

type ComposerReader = {
  composerHoldsUnsentText: (ptyId: string) => boolean
  readUnsentText: (ptyId: string) => Promise<boolean | null>
}

type UnsentTextMoverArgs = [
  composers: ComposerReader,
  tellPaneHeld: (ptyId: string, held: AgentHeldForUnsentTextEvent) => void,
  deps: Omit<AutomaticPaneMoveDeps, 'onHeldForUnsentText' | 'readUnsentText'>
]

/** The mover for real terminals: it leaves a pane alone while its composer holds unsent text. */
export function createUnsentTextPaneMover(...args: UnsentTextMoverArgs): AutomaticPaneMover {
  return new AutomaticPaneMover(unsentTextPaneMoveDeps(...args))
}

/** Its deps alone, for the fork's gated mover (BAD-1670). */
export function unsentTextPaneMoveDeps(
  ...[composers, tellPaneHeld, deps]: UnsentTextMoverArgs
): AutomaticPaneMoveDeps {
  return {
    ...deps,
    restartRefusalBeforeStop: (pty) =>
      deps.restartRefusalBeforeStop(pty) ??
      (composers.composerHoldsUnsentText(pty.ptyId) ? UNSENT_INPUT : null),
    readUnsentText: (ptyId) => composers.readUnsentText(ptyId),
    onHeldForUnsentText: (agent, { pty }) =>
      tellPaneHeld(pty.ptyId, { agent, worktreeId: pty.worktreeId })
  }
}
