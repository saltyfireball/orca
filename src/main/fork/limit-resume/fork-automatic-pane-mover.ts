// Fork (BAD-1670, FORK.md "Limit resume"): upstream's AutomaticPaneMover with the fork's gate in
// front of each restart. `runtime-structured-agent-host.ts` makes this class in place of the stock
// one, so `automatic-pane-move.ts` (at max-lines) carries no fork lines. Since v1.4.313 upstream's
// mover runs every check and then calls its `restartAgentPaneInPlace` dep, so the gate sits in that
// dep: `movePane` notes the pane it moves (by its pty), and the restart asks the gate first. A gate
// that holds the pane leaves it as it is (`movePane` answers with the gate's reason); one that
// answers restart runs upstream's restart, without the continue prompt when the gate allows none.
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../providers/accounts/automatic-switch-adapter'
import {
  AutomaticPaneMover,
  type AutomaticPaneMoveDeps,
  type AutomaticPaneMoveResult
} from '../../runtime/session-lifecycle/projection/automatic-pane-move'
import type { ForkPaneMoveGate, ForkPaneMoveGateAnswer } from './account-switch-restart'

export { forkAutomaticPaneMoveGate } from './account-switch-restart'

type MoveOptions = Parameters<AutomaticPaneMover['movePane']>[3]

type MoveCall = {
  provider: AutomaticSwitchProvider
  paneKey: string
  target: string | null
  selected: boolean
  retry: () => void
  refusal?: Extract<ForkPaneMoveGateAnswer, { restart: false }>['reason']
}

export class ForkAutomaticPaneMover extends AutomaticPaneMover {
  private readonly calls: Map<string, MoveCall>

  constructor(deps: AutomaticPaneMoveDeps, gate: ForkPaneMoveGate) {
    const calls = new Map<string, MoveCall>()
    super({
      ...deps,
      restartAgentPaneInPlace: async (...args) => {
        const [ptyId, session, stillCurrent, beforeStop] = args
        const call = calls.get(ptyId)
        if (!call) {
          return deps.restartAgentPaneInPlace(...args)
        }
        const answer = gate({
          provider: call.provider,
          paneKey: call.paneKey,
          targetAccount: call.target,
          continueAfterLimit: session.followupPrompt !== undefined,
          selected: call.selected,
          retry: call.retry
        })
        if (!answer.restart) {
          call.refusal = answer.reason
          return { ok: false, reason: 'busy' }
        }
        if (answer.continueAfterLimit || session.followupPrompt === undefined) {
          return deps.restartAgentPaneInPlace(...args)
        }
        const {
          followupPrompt: _prompt,
          assertBeforeFollowup: _assert,
          followupBeforePaste: _paste,
          ...withoutFollowup
        } = session
        return deps.restartAgentPaneInPlace(ptyId, withoutFollowup, stillCurrent, beforeStop)
      }
    })
    this.calls = calls
  }

  override async movePane(
    provider: AutomaticSwitchProvider,
    terminal: AutomaticSwitchTerminalAdapter,
    pane: AutomaticSwitchTerminalPane,
    options?: MoveOptions
  ): Promise<AutomaticPaneMoveResult> {
    const ptyId = pane.pty.ptyId
    const call: MoveCall = {
      provider,
      paneKey: pane.paneKey,
      target: options?.target !== undefined ? options.target : terminal.hostAccount(),
      selected: options?.selected === true,
      retry: () => {
        const current = terminal.paneForKey?.(pane.paneKey) ?? pane
        void this.movePane(provider, terminal, current)
      }
    }
    this.calls.set(ptyId, call)
    try {
      const result = await super.movePane(provider, terminal, pane, options)
      // Upstream's move reasons are a closed list since v1.4.326; a held pane reads as switched off.
      return call.refusal ? { moved: false, reason: 'disabled' } : result
    } finally {
      if (this.calls.get(ptyId) === call) {
        this.calls.delete(ptyId)
      }
    }
  }
}
