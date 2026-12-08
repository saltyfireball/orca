// BAD-1592 (FORK.md "Webhook automations", "Pause all"): a delivery to the fork's webhook listener
// starts its automation as a manual run, which a person's Run now is; it is not a person. While Pause
// all is engaged or past the automation's daily or weekly cap it is skipped as a scheduled run is,
// recorded in run history with the hook's name, and nothing is caught up after release.
import { AsyncLocalStorage } from 'node:async_hooks'
import { forkAutomationCapRefusalAny } from '../agent-guards/agent-guards-scopes'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'

const delivery = new AsyncLocalStorage<string>()

/** Runs `run` (the run a delivery starts) as the delivery of hook `hookName`. */
export function runAsForkWebhookDelivery<T>(hookName: string, run: () => T): T {
  return delivery.run(hookName, run)
}

/** Dispatch hook: why a run a webhook delivery started must not start (its automation's cap, then
 *  Pause all), or null outside a delivery. */
export function forkWebhookRunRefusal(automationId: string): string | null {
  const hook = delivery.getStore()
  if (hook === undefined) {
    return null
  }
  const held = forkAutomationCapRefusalAny(automationId) ?? forkPauseAllRefusal()
  return held ? `${held} Webhook ${JSON.stringify(hook.slice(0, 80))} asked for this run.` : null
}
