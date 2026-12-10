// BAD-1630 (FORK.md "An agent changes only its own automations"): upstream's webhooks.reveal,
// rotate, secret and sample hand out or replace what starts an automation from outside (its key and
// URL, its signing secret) or send it a call. They follow BAD-1542's maker rule: an agent goes at
// once only on a hook of an automation it made; another's waits for a person in the app, and a host
// with no window refuses, naming the maker. A person (the window, the phone) is unchanged.
// No orca CLI command calls these four, so the CLI's transport with no session evidence is an agent
// speaking the RPC by hand: it is read as an agent of no known maker and waits for a person too.
// BAD-1686: upstream's webhooks.pause and webhooks.delete (no orca CLI command calls them either)
// read their caller through the same `forkWebhookCallerOf`.
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import {
  forkRequireAutomationChangeRight,
  type AutomationChangeAction
} from './automation-change-caller'

type KeyAction = Extract<
  AutomationChangeAction,
  'webhook-reveal' | 'webhook-rotate' | 'webhook-secret' | 'webhook-sample'
>

/** The caller of an upstream webhook method that no orca CLI command calls: the CLI's transport
 *  with no session evidence is an agent of no known maker; anyone else is as read. */
export function forkWebhookCallerOf(
  context: Pick<Parameters<typeof forkRequireAutomationChangeRight>[0], 'caller'>,
  caller: AutomationMaker
): AutomationMaker {
  return caller.kind === 'service' && isAgentRpcCaller(context.caller)
    ? { kind: 'agent', machine: caller.machine }
    : caller
}

/** Returns once the caller may use the key method on `automationId`'s hook; throws the refusal. */
export async function forkRequireWebhookKeyRight(
  context: Parameters<typeof forkRequireAutomationChangeRight>[0],
  caller: AutomationMaker,
  automationId: string,
  action: KeyAction
): Promise<void> {
  await forkRequireAutomationChangeRight(
    context,
    forkWebhookCallerOf(context, caller),
    automationId,
    action
  )
}
