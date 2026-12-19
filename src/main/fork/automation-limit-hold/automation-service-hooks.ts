// Fork hooks where automation-service.ts settles a run (`markDispatchResult`). That upstream file
// sits at max-lines, so both are one call (BAD-1640), in the order they ran there. Since the v1.4.315
// merge three of its upstream imports come through here too, as one namespace import.
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AutomationTriggerRunContext } from '../../automations/automation-trigger-runs'
import { startChainedRuns } from '../../automations/automation-chain-start'
import { forkAutomationRunSettled } from './automation-limit-hold'

export { writeAutomationRunUsage } from '../../automations/run-history/run-usage-collection'
export { reportAutomationScheduleDrift } from '../../automations/dispatch/schedule-drift-report'
export { runDueAutomations } from '../../automations/automation-due-runs'

export function forkAutomationRunEnded(
  ctx: AutomationTriggerRunContext,
  settings: Readonly<GlobalSettings>,
  run: AutomationRun
): void {
  // BAD-689: automations that start on this run ending; detached so a launch never holds the result.
  void startChainedRuns(ctx, settings, run)
  // BAD-1332: a signed-out run counts toward the switch-off.
  forkAutomationRunSettled(run)
}
