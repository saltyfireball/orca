// BAD-1592 (FORK.md "Webhook automations", "Pause all"): a delivery to the fork's webhook listener
// starts its automation as a manual run, which a person's Run now is; it is not a person. While Pause
// all is engaged or past the automation's daily or weekly cap it is skipped as a scheduled run is,
// recorded in run history with the hook's name, and nothing is caught up after release.
// BAD-1627: a delivery whose run is refused for any reason drops its payload, so no later run of the
// automation carries it.
// BAD-1685: a switched-off automation is held too; off means off for its hooks.
import { AsyncLocalStorage } from 'node:async_hooks'
import { forkAutomationCapRefusalAny } from '../agent-guards/agent-guards-scopes'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'
import { forkWebhookDeliveryAutomation } from './webhook-run-payload'

type Delivery = {
  hookName: string
  automationId: string
  /** Called once when the dispatch refuses the run this delivery asked for; with the chat it is
   *  held for at the wake limit (BAD-2210), which keeps the payload. */
  onRefused: (heldFor?: string) => void
  heldFor?: string
}

const delivery = new AsyncLocalStorage<Delivery>()

/** Runs `run` (the run a delivery starts) as the delivery of hook `hookName`. */
export function runAsForkWebhookDelivery<T>(input: Delivery, run: () => T): T {
  let refused = false
  return delivery.run(
    {
      ...input,
      onRefused: (heldFor) => {
        if (!refused) {
          refused = true
          input.onRefused(heldFor)
        }
      }
    },
    () => forkWebhookDeliveryAutomation.run(input.automationId, run)
  )
}

const SWITCHED_OFF_RUN = 'The automation is switched off; a webhook delivery does not start it.'

/** BAD-1627: why a delivery for this automation is held now, as its sender is told (no spend
 *  figures leave the host), or null. BAD-1685: `enabled` is the automation's own switch. */
export function forkWebhookDeliveryHoldReason(
  automationId: string,
  enabled: boolean
): string | null {
  if (!enabled) {
    return 'the automation is switched off'
  }
  if (forkAutomationCapRefusalAny(automationId)) {
    return 'the automation is past its spend cap'
  }
  return forkPauseAllRefusal() ? 'Pause all is engaged' : null
}

/** Dispatch hook: why a run a webhook delivery started must not start (its automation switched
 *  off, its cap, then Pause all), or null outside a delivery. */
export function forkWebhookRunRefusal(automationId: string, enabled: boolean): string | null {
  const current = delivery.getStore()
  if (current === undefined) {
    return null
  }
  const held =
    (enabled ? null : SWITCHED_OFF_RUN) ??
    forkAutomationCapRefusalAny(automationId) ??
    forkPauseAllRefusal()
  return held
    ? `${held} Webhook ${JSON.stringify(current.hookName.slice(0, 80))} asked for this run.`
    : null
}

/** Dispatch hook (BAD-1627): the run of `automationId` was refused; inside a delivery for that
 *  automation its payload is dropped. */
export function forkWebhookRunRefused(automationId: string): void {
  const current = delivery.getStore()
  if (current?.automationId === automationId) {
    current.onRefused(current.heldFor)
  }
}

/** BAD-2210: the run about to be refused is a delivery's, held for this chat. */
export function forkWebhookDeliveryHeldFor(automationId: string, chat: string): void {
  const current = delivery.getStore()
  if (current?.automationId === automationId) {
    current.heldFor = chat
  }
}
