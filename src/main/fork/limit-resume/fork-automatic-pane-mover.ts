// Fork (BAD-1670, FORK.md "Limit resume"): upstream's AutomaticPaneMover with the fork's gate in
// front of each restart. `runtime-structured-agent-host.ts` makes this class in place of the stock
// one, so `automatic-pane-move.ts` (at max-lines) carries no fork lines but `protected` on
// `restartPane`. A gate that holds the pane leaves it as it is; one that answers restart runs
// upstream's restart with the continue it allows.
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../providers/accounts/automatic-switch-adapter'
import {
  AutomaticPaneMover,
  type AutomaticPaneMoveDeps
} from '../../runtime/session-lifecycle/projection/automatic-pane-move'
import type { ForkPaneMoveGate } from './account-switch-restart'

export { forkAutomaticPaneMoveGate } from './account-switch-restart'

export class ForkAutomaticPaneMover extends AutomaticPaneMover {
  constructor(
    deps: AutomaticPaneMoveDeps,
    private readonly gate: ForkPaneMoveGate
  ) {
    super(deps)
  }

  protected override async restartPane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    targetAccount: string | null,
    continueAfterLimit: boolean
  ): Promise<boolean> {
    let answer: ReturnType<ForkPaneMoveGate>
    try {
      answer = this.gate({
        provider,
        paneKey: pane.paneKey,
        targetAccount,
        continueAfterLimit,
        retry: () => {
          const current = terminal.paneForKey?.(pane.paneKey) ?? pane
          void this.movePane(provider, terminal, current, { continueAfterLimit })
        }
      })
    } catch (error) {
      console.warn('[runtime] could not move a terminal after automatic account switch', {
        provider,
        ptyId: pane.pty.ptyId,
        error
      })
      return false
    }
    return answer.restart
      ? super.restartPane(provider, terminal, pane, targetAccount, answer.continueAfterLimit)
      : false
  }
}
