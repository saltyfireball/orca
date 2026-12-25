// Fork hooks for runtime-structured-agent-host.ts, one import there so the upstream file stays
// within its line budget.
// - forkPaneMover (BAD-1670): the fork's gate in front of each automatic pane restart.
// - forkUsageLimitAutoContinueOn (SLRM-2309, BAD-1580): auto-continue is on with the stock
//   toggle, account switching or forkLimitResume.
import { unsentTextPaneMoveDeps } from '../../runtime/session-lifecycle/projection/unsent-text-pane-mover'
import { ForkAutomaticPaneMover, forkAutomaticPaneMoveGate } from './fork-automatic-pane-mover'

export { forkUsageLimitAutoContinueOn } from './limit-resume-native'

/** Upstream's mover (it leaves a pane with unsent text alone) with the fork's gate (BAD-1670). */
export function forkPaneMover(
  settings: Parameters<typeof forkAutomaticPaneMoveGate>[0],
  ...mover: Parameters<typeof unsentTextPaneMoveDeps>
): ForkAutomaticPaneMover {
  return new ForkAutomaticPaneMover(
    unsentTextPaneMoveDeps(...mover),
    forkAutomaticPaneMoveGate(settings)
  )
}
