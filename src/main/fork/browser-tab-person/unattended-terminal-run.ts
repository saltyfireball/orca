// BAD-2298: a terminal whose automation run is still open and that no person started has nobody to ask.
import { isFinalAutomationRunStatus } from '#shared/automations/history/automation-run'
import type { RpcContext } from '../../runtime/rpc/core'
import type { RuntimePtyWorktreeRecord } from '../../runtime/terminal/records/runtime-terminal-state-records'
import { forkAgentAskedForRun } from '../automation-run-caller/manual-run-caller'

export function forkTerminalRunUnattended(ctx: RpcContext, pty: RuntimePtyWorktreeRecord): boolean {
  const { paneKey } = ctx.runtime.parts.records.paneOfPty(pty)
  const [newest] = ctx.runtime.parts.host
    .requireStore()
    .listAutomationRuns()
    .filter(
      (run) =>
        !isFinalAutomationRunStatus(run.status) &&
        (run.terminalPtyId
          ? run.terminalPtyId === pty.ptyId
          : Boolean(run.terminalPaneKey) && run.terminalPaneKey === paneKey)
    )
    .toSorted((a, b) => b.createdAt - a.createdAt)
  return newest !== undefined && (newest.trigger !== 'manual' || forkAgentAskedForRun(newest))
}
