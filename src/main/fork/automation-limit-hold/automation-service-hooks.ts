// Fork hooks where automation-service.ts settles a run (`markDispatchResult`). That upstream file
// sits at max-lines, so both are one call (BAD-1640), in the order they ran there. Since the v1.4.315
// merge three of its upstream imports come through here too, as one namespace import.
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AutomationTriggerRunContext } from '../../automations/automation-trigger-runs'
import { runDueAutomations } from '../../automations/automation-due-runs'
import { forkChainEndedRun, forkRaiseGivenUpSlots } from '../automation-chain-retries/slot-failures'
import { forkAutomationRunSettled } from './automation-limit-hold'

export { writeAutomationRunUsage } from '../../automations/run-history/run-usage-collection'
export { forkGuardStoppedResult } from '../agent-guards/automation-run-stops'
export { reportAutomationScheduleDrift } from '../../automations/dispatch/schedule-drift-report'

/** One scheduler pass. BAD-2159: the slots whose failed starts are not tried again tell their
 *  `automation.run_failed` rules, beside the pass, so reading what is owed never delays a due run. */
export function forkRunDueAutomations(
  pass: Parameters<typeof runDueAutomations>[0],
  settings: Readonly<GlobalSettings>
): Promise<void> {
  void forkRaiseGivenUpSlots(pass.ctx, settings, pass.now)
  return runDueAutomations(pass)
}

export function forkAutomationRunEnded(
  ctx: AutomationTriggerRunContext,
  settings: Readonly<GlobalSettings>,
  run: AutomationRun
): void {
  // BAD-689: automations that start on this run ending; detached so a launch never holds the result.
  void forkChainEndedRun(ctx, settings, run)
  // BAD-1332: a signed-out run counts toward the switch-off.
  forkAutomationRunSettled(run)
}
