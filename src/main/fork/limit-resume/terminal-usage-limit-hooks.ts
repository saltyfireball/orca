// Fork hook for upstream's terminal-usage-limit.ts, which sits at max-lines: its local limit note
// also ends the pane's account switch streak when a terminal turn ended without a usage limit
// (FORK.md "Merge notes: upstream v1.4.309").
import { noteLocalTerminalLimit as upstreamNoteLocalTerminalLimit } from '../../runtime/terminal/recovery/terminal-usage-limit-detect'
import { forkAccountSwitchStreakEndOn } from './account-switch-restart'

export const noteLocalTerminalLimit: typeof upstreamNoteLocalTerminalLimit = (...args) => {
  const [, row, adapter, limit, , isTurnEnd] = args
  if (row) {
    forkAccountSwitchStreakEndOn(Boolean(isTurnEnd && adapter?.terminal && !limit), row.paneKey)
  }
  return upstreamNoteLocalTerminalLimit(...args)
}
