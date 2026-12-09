// Goal loop (BAD-822, FORK.md "Goal loop"): the hook pty-exit-lifecycle.ts calls with the panes a
// terminal exit retired. A close through Orca ends the pane's goal quietly; any other end is a lost
// agent. One call, as that upstream file sits at max-lines (BAD-1640).
import {
  isDeliberateTerminalExit,
  type TerminalExitCause
} from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { noteForkGoalAgentsClosed } from './goal-close-notes'

export function noteForkGoalPanesExited(
  cause: TerminalExitCause,
  panes: Iterable<string | null | undefined>
): void {
  if (isDeliberateTerminalExit(cause)) {
    noteForkGoalAgentsClosed(panes)
  }
}
