// Fork hooks for automation-dispatch-request.ts, which sits at max-lines (BAD-1640): one import.
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { forkAutomationCapRefusal } from '../agent-guards/agent-guards-scopes'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import { forkWebhookRunRefusal } from '../webhooks/webhook-run-hold'
import { forkAgentManualRunRefusal } from './manual-run-caller'

export {
  forkAutomationAccountRecorded,
  forkAutomationAccountRefusal
} from '../automation-limit-hold/automation-limit-hold'
export {
  forkPrecheckMayBeBot,
  forkRunPrecheckAsMaker
} from '../pairing-person/host-started-programs'
export { forkLaunchUnlessHeld } from './created-workspace-hold'
export { withForkWebhookPayload } from '../webhooks/webhook-payload'
export { forkWebhookRunRefused } from '../webhooks/webhook-run-hold'
export { forkWakeRunHeld } from '../wake-limit/wake-limit-runs'

/** Why a run starts nothing now, or null: a manual run an agent or a webhook asked for, held as a
 *  scheduled one is (BAD-1543, BAD-1592, BAD-1685); then the spend cap (BAD-679); then Pause all
 *  (BAD-685), which never holds a person's Run now. */
export function forkAutomationRunHeld(
  automation: Pick<Automation, 'id' | 'enabled'>,
  trigger: AutomationRun['trigger']
): string | null {
  const manual = trigger === 'manual'
  return (
    (manual
      ? (forkWebhookRunRefusal(automation.id, automation.enabled) ??
        forkAgentManualRunRefusal(automation.id))
      : null) ??
    forkAutomationCapRefusal(automation.id, trigger) ??
    (manual ? null : forkPauseAllRefusal())
  )
}
