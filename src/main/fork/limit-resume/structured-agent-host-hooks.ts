// Fork hooks for runtime-structured-agent-host.ts, one import there so the upstream file stays
// within its line budget.
// - forkPaneMover (BAD-1670): the fork's gate in front of each automatic pane restart.
// - forkUsageLimitAutoContinueOn (SLRM-2309, BAD-1580): auto-continue is on with the stock
//   toggle, account switching or forkLimitResume.
import { ForkAutomaticPaneMover, forkAutomaticPaneMoveGate } from './fork-automatic-pane-mover'

export { forkUsageLimitAutoContinueOn } from './limit-resume-native'

/** The automatic pane mover with the fork's gate (BAD-1670), in one call (v1.4.309 merge). */
export function forkPaneMover(
  settings: Parameters<typeof forkAutomaticPaneMoveGate>[0],
  deps: ConstructorParameters<typeof ForkAutomaticPaneMover>[0]
): ForkAutomaticPaneMover {
  return new ForkAutomaticPaneMover(deps, forkAutomaticPaneMoveGate(settings))
}
