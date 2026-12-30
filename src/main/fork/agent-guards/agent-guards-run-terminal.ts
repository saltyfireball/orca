// BAD-2247 (FORK.md "Spend caps for every agent"): ends the terminal an automation's run opened itself,
// once a limit stopped the run. Orca's own terminal stop does it, which ends the process tree and the
// groups of that terminal and nothing by name. Keep electron out of this file.
import { runOwnHandle } from '../../automations/terminal-retention/runtime-run-terminal-retention'
import type { LimitResumeRuntime } from '../limit-resume/limit-resume-host'
import type { ForkRuntimeParts } from '../runtime-parts'
import { agentGuardAutomationRun, agentGuardRunOpenedTerminal } from './agent-guards-scopes'

export type RunTerminalRuntime = LimitResumeRuntime &
  ForkRuntimeParts<{
    records: 'getTerminalPtyIdForHandle'
    ptyHost: 'getPtyLivenessVerdict'
    stops: 'sleepTerminalBesideOthers' | 'stopExactTerminalsForWorktree'
  }>

export function ownRunTerminalEnd(
  live: RunTerminalRuntime,
  paneKey: string,
  automationId: string
): (() => Promise<boolean>) | null {
  const run = agentGuardAutomationRun(paneKey, automationId)?.run
  const ptyId = run?.terminalPtyId
  if (!run?.workspaceId || !ptyId || !runOwnHandle(live, run)) {
    return null
  }
  const facts = live.parts.records.terminalRunFacts
  // Typed text, not a look at it: only typing starts a command of the person's own.
  const ownCommandsOnly = (): boolean =>
    facts.read(ptyId, undefined).freshSpawn && facts.readLastTypedInputAt(ptyId) === null
  if (!agentGuardRunOpenedTerminal(run) || !ownCommandsOnly()) {
    return null
  }
  const workspace = `id:${run.workspaceId}`
  return async () => {
    // Asleep, the pane stays and its agent's session can be opened again; not every agent can sleep.
    const slept = await live.parts.stops
      .sleepTerminalBesideOthers(workspace, ptyId, ownCommandsOnly)
      .catch(() => false)
    if (slept) {
      return true
    }
    try {
      const stop = await live.parts.stops.stopExactTerminalsForWorktree(workspace, [ptyId], {
        targetOnly: true,
        confirmStop: ownCommandsOnly
      })
      return stop.stoppedPtyIds.includes(ptyId)
    } catch (error) {
      console.warn('[fork-agent-guards] could not end a stopped run terminal', error)
      return false
    }
  }
}
