// SLRM-2271 (FORK.md "Webhook automations"): `orca webhooks` and the Settings card. host-admin:
// a webhook opens a way in from the network, like the other host-level switches.
// BAD-1592: add, rotate (it hands out the secret) and remove follow BAD-1542's maker rule.
import { defineMethod, type RpcContext } from '../../core'
import {
  ForkWebhookAddParams,
  ForkWebhookListParams,
  ForkWebhookTargetParams
} from '../../../../../shared/fork/webhooks'
import {
  addForkWebhook,
  forkWebhookAutomationId,
  listForkWebhooks,
  removeForkWebhook,
  rotateForkWebhook
} from '../../../../fork/webhooks/webhook-service'
import { forkAutomationMakerOfCaller } from '../../../../fork/automation-maker/automation-maker-caller'
import {
  forkRequireAutomationChangeRight,
  type AutomationChangeAction
} from '../../../../fork/automation-maker/automation-change-caller'
import { ownerTokenStore } from './fork-owner-token'

async function makerRule(
  context: RpcContext,
  automationId: string | null,
  action: AutomationChangeAction
): Promise<void> {
  if (automationId === null) {
    // No such hook: the service says so.
    return
  }
  const caller = await forkAutomationMakerOfCaller(context, undefined, undefined, ownerTokenStore)
  await forkRequireAutomationChangeRight(context, caller, automationId, action)
}

export const FORK_WEBHOOK_METHODS = [
  defineMethod({
    name: 'fork.webhooks.list',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWebhookListParams,
    handler: async () => listForkWebhooks()
  }),
  defineMethod({
    name: 'fork.webhooks.add',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWebhookAddParams,
    handler: async (params, context) => {
      await makerRule(context, params.automationId, 'webhook-add')
      return addForkWebhook(params)
    }
  }),
  defineMethod({
    name: 'fork.webhooks.rotate',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWebhookTargetParams,
    handler: async (params, context) => {
      await makerRule(context, forkWebhookAutomationId(params.target), 'webhook-rotate')
      return rotateForkWebhook(params.target)
    }
  }),
  defineMethod({
    name: 'fork.webhooks.remove',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkWebhookTargetParams,
    handler: async (params, context) => {
      await makerRule(context, forkWebhookAutomationId(params.target), 'webhook-remove')
      return removeForkWebhook(params.target)
    }
  })
] as const
