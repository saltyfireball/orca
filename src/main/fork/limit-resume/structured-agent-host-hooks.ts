// Fork hooks for runtime-structured-agent-host.ts, one import there so the upstream file stays
// within its line budget.
// - ForkAutomaticPaneMover / forkAutomaticPaneMoveGate (BAD-1670): the fork's gate in front of
//   each automatic pane restart.
// - forkUsageLimitAutoContinueOn (SLRM-2309, BAD-1580): auto-continue is on with the stock
//   toggle, account switching or forkLimitResume.
export { ForkAutomaticPaneMover, forkAutomaticPaneMoveGate } from './fork-automatic-pane-mover'
export { forkUsageLimitAutoContinueOn } from './limit-resume-native'
