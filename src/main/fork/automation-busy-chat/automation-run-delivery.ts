// Fork (BAD-1826, FORK.md "An automation can steer into its chat's running turn"): the run update's
// durable fields, behind one call so the upstream run update stays inside its line limit.
import {
  runStartFailureFlags,
  type AutomationDispatchResult,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'

/** Upstream's pre-start failure flags, then the chat delivery its dispatch recorded; a later update
 *  (its completion) keeps that delivery through the run update's `...current`. */
export function forkDurableRunFields(
  result: AutomationDispatchResult,
  current: Pick<AutomationRun, 'error' | 'notStarted' | 'retryableStartFailure'>
): Pick<AutomationRun, 'notStarted' | 'retryableStartFailure' | 'forkChatDelivery'> {
  return {
    ...runStartFailureFlags(result, current),
    ...(result.forkChatDelivery ? { forkChatDelivery: result.forkChatDelivery } : {})
  }
}
