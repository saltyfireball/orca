import { SHARE_BY_BOT } from '../../../../shared/bots/sharing/bot-share-rpc-methods'
import {
  WebhookCallShow,
  WebhookCalls,
  WebhookCard,
  WebhookCheck,
  WebhookDelete,
  WebhookPause,
  WebhookReveal,
  WebhookRotate,
  WebhookSample,
  WebhookSecret,
  WebhooksList
} from '../../../../shared/rpc-contract/webhooks-params'
import { deleteAutomationRecordingCancelledWait } from '../../../bots/automations/bot-wait-cancel'
import type { WebhookHostService } from '../../../webhooks/webhook-host-service'
import { dropWebhookRule } from '../../../webhooks/webhook-hooks'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod, type RpcContext } from '../core'
import { forkAutomationMakerOfCaller } from '../../../fork/automation-maker/automation-maker-caller'
import {
  forkAutomationChangeAs,
  type AutomationChangeAction
} from '../../../fork/automation-maker/automation-change-caller'
import { ownerTokenStore } from './fork/fork-owner-token'
import {
  forkRequireWebhookKeyRight,
  forkWebhookCallerOf
} from '../../../fork/automation-maker/webhook-key-caller'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

function webhooks(runtime: OrcaRuntimeService): WebhookHostService {
  const service = runtime.parts.commands.automations.getWebhooks()
  if (!service) {
    throw new Error('webhooks_unavailable')
  }
  return service
}

/** Fork (BAD-1131): a pause or a dropped rule is an automation edit, stamped with its caller like
 *  one. BAD-1592: an agent's on another maker's automation waits for a person (BAD-1542's rule).
 *  BAD-1686: no CLI command calls pause or delete, so the CLI's transport with no session evidence
 *  is read as an agent, as for the key methods. */
async function asCaller<T>(
  context: RpcContext,
  automationId: string,
  action: AutomationChangeAction,
  run: () => T
): Promise<Awaited<T>> {
  const maker = await forkAutomationMakerOfCaller(context, undefined, undefined, ownerTokenStore)
  return forkAutomationChangeAs(
    context,
    forkWebhookCallerOf(context, maker),
    automationId,
    action,
    run
  )
}

/** Fork (BAD-1630): the key methods follow the maker rule; the CLI's transport with no session
 *  evidence (no CLI command calls them) waits for a person too. */
async function keyRight(
  context: RpcContext,
  hookId: string,
  action: Parameters<typeof forkRequireWebhookKeyRight>[3]
): Promise<void> {
  const automation = webhooks(context.runtime).automationOf(hookId)
  const maker = await forkAutomationMakerOfCaller(context, undefined, undefined, ownerTokenStore)
  await forkRequireWebhookKeyRight(context, maker, automation.id, action)
}

// No CLI command or agent tool calls reveal, rotate or secret: keys stay out of transcripts. Owner
// scope can still reach them, as it can everything on this host; an agent only its own (BAD-1630).
export const WEBHOOK_METHODS = [
  defineMethod({
    name: 'webhooks.list',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhooksList,
    handler: async ({ botId }, { runtime }): Promise<RpcResultByMethod['webhooks.list']> => ({
      hooks: await webhooks(runtime).list(botId)
    })
  }),
  defineMethod({
    name: 'webhooks.card',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookCard,
    handler: async ({ hookId }, { runtime }): Promise<RpcResultByMethod['webhooks.card']> =>
      webhooks(runtime).card(hookId)
  }),
  defineMethod({
    name: 'webhooks.calls',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookCalls,
    handler: async ({ hookId }, { runtime }): Promise<RpcResultByMethod['webhooks.calls']> => ({
      calls: await webhooks(runtime).calls(hookId)
    })
  }),
  defineMethod({
    name: 'webhooks.call',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WebhookCallShow,
    handler: async ({ hookId, callId }, { runtime }): Promise<RpcResultByMethod['webhooks.call']> =>
      webhooks(runtime).callText(hookId, callId)
  }),
  defineMethod({
    name: 'webhooks.check',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookCheck,
    handler: async (
      { hookId, filters },
      { runtime }
    ): Promise<RpcResultByMethod['webhooks.check']> => webhooks(runtime).check(hookId, filters)
  }),
  defineMethod({
    name: 'webhooks.sample',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookSample,
    handler: async (
      { hookId, operationId },
      context
    ): Promise<RpcResultByMethod['webhooks.sample']> => {
      await keyRight(context, hookId, 'webhook-sample')
      return webhooks(context.runtime).sample(hookId, operationId)
    }
  }),
  defineMethod({
    name: 'webhooks.pause',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookPause,
    // One hook per automation, so pausing either is the same. pending: the cloud hasn't confirmed yet.
    handler: async ({ hookId, paused }, context): Promise<RpcResultByMethod['webhooks.pause']> => {
      const { runtime } = context
      const automation = webhooks(runtime).automationOf(hookId)
      await asCaller(context, automation.id, paused ? 'webhook-pause' : 'webhook-unpause', () =>
        runtime.parts.commands.automations.update(automation.id, { enabled: !paused })
      )
      return { paused, pending: await webhooks(runtime).lifecyclePending(hookId) }
    }
  }),
  defineMethod({
    name: 'webhooks.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookDelete,
    handler: async ({ hookId }, context): Promise<RpcResultByMethod['webhooks.delete']> => {
      const { runtime } = context
      // The cloud deletes the hook once nothing here lists its rule.
      const automation = webhooks(runtime).automationOf(hookId)
      await asCaller(context, automation.id, 'webhook-remove', () =>
        dropWebhookRule<Promise<unknown>>(automation, {
          setTriggers: async (id, on) => runtime.parts.commands.automations.update(id, { on }),
          remove: (id) => deleteAutomationRecordingCancelledWait(runtime, id, undefined)
        })
      )
      return { removed: true, pending: await webhooks(runtime).lifecyclePending(hookId) }
    }
  }),
  defineMethod({
    name: 'webhooks.reveal',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookReveal,
    handler: async ({ hookId }, context): Promise<RpcResultByMethod['webhooks.reveal']> => {
      await keyRight(context, hookId, 'webhook-reveal')
      return webhooks(context.runtime).reveal(hookId)
    }
  }),
  defineMethod({
    name: 'webhooks.rotate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookRotate,
    handler: async (
      { hookId, ...body },
      context
    ): Promise<RpcResultByMethod['webhooks.rotate']> => {
      await keyRight(context, hookId, 'webhook-rotate')
      return webhooks(context.runtime).rotate(hookId, body)
    }
  }),
  defineMethod({
    name: 'webhooks.secret',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WebhookSecret,
    handler: async (params, context): Promise<RpcResultByMethod['webhooks.secret']> => {
      await keyRight(context, params.hookId, 'webhook-secret')
      return webhooks(context.runtime).setSecret(params)
    }
  })
]
