import '../../../../../shared/remote-runtime/protocol/protocol-version'
import { AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import type { AutomationOwnerPrecondition } from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { defineMethod, type RpcContext, InvalidArgumentError } from '../../core'
import { previewAutomationRunsPage } from './automation-runs-preview-page'
import {
  forkAutomationChangeGate,
  forkAutomationRunsHandler
} from '../fork/fork-automations-method-hooks'
import {
  attachAutomationRunsWaiting,
  attachAutomationRunWaiting
} from '../../../../automations/observation/automation-run-waiting'
import {
  AutomationCreate,
  AutomationId,
  AutomationList,
  AutomationRunCancel,
  AutomationRunNow,
  AutomationRuns,
  AutomationUpdate
} from '../../../../../shared/rpc-contract/automations/automation-params'
import { recordAutomationSavedCard } from '../../../automation-saved-card'
import { deleteAutomationRecordingCancelledWait } from '../../../../bots/bot-wait-cancel'
import { LOOK_AROUND_REFUSAL } from '../../../../bots/bot-look-around-policy'
import { automationForClient, readsGoogleRules } from '../../google-rules-for-client'
import {
  assertBotGroupRoomAutomationCaller,
  targetInCallerChat,
  withCallerHome
} from './runs-in-caller-chat'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import { onceClaimed } from '../../../../../shared/automation-once'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { noteAgentEventPersonRun } from '../../../../fork/agent-events/agent-event-ledger'
import { forkAutomationMakerOfCaller } from '../../../../fork/automation-maker/automation-maker-caller'
import { runAsForkAutomationMaker } from '../../../../fork/automation-maker/automation-maker-scope'
import { ownerTokenStore } from '../fork/fork-owner-token'
import { forkAutomationChangeAs } from '../../../../fork/automation-maker/automation-change-caller'
import {
  forkManualRunAsker,
  runAsForkManualRunAsker
} from '../../../../fork/automation-run-caller/manual-run-caller'
import { forkEndedWaitShow } from '../../../../fork/ended-waits/ended-wait-reads'

function mutationOwner(
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  context: RpcContext
): AutomationOwnerPrecondition | undefined {
  if (
    expectedOwner ||
    context.clientCapabilities === undefined ||
    context.clientCapabilities.includes(AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY)
  ) {
    return expectedOwner
  }
  // Legacy clients cannot echo owner metadata, so snapshot it at the RPC boundary.
  return context.runtime.automationOwnerPrecondition(id) ?? undefined
}

/** A session id names a chat only on its own host, so a paired client's claim names none. */
function chatOfCaller(
  callerSessionId: string | undefined,
  context: Pick<RpcContext, 'pairedDeviceId'>
): string | undefined {
  return context.pairedDeviceId === undefined ? callerSessionId : undefined
}

/** Waits whose one run has started: each is deleted once that run finishes, not waiting meanwhile. */
function firedWaits(
  runtime: Pick<RpcContext['runtime'], 'listAutomationRunsByAutomation'>,
  automations: readonly Automation[]
): string[] {
  const waits = automations.filter((automation) => automation.once).map(({ id }) => id)
  if (waits.length === 0) {
    return []
  }
  try {
    const runs = runtime.listAutomationRunsByAutomation(waits)
    return waits.filter((id) => onceClaimed(runs.get(id) ?? []))
  } catch {
    // Unreadable run history must not fail the list; its waits read as before.
    return []
  }
}

/** A look-around run only reads, so it can't make or change automations. */
function refuseFromLookAround(callerSessionId: string | undefined, context: RpcContext): void {
  const caller = chatOfCaller(callerSessionId, context)
  if (caller && context.runtime.lookAround?.botOfLook(caller)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}

export const AUTOMATION_METHODS = [
  defineMethod({
    name: 'automation.list',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationList,
    // The projection retains `automations`, so old clients ignore the added owner metadata.
    handler: (params, context) => {
      const listed = context.runtime.listAutomationsForScope(params)
      const fired = firedWaits(context.runtime, listed.automations)
      return {
        ...listed,
        ...(readsGoogleRules(context)
          ? {}
          : {
              automations: listed.automations.map((entry) => automationForClient(entry, context))
            }),
        ...(fired.length > 0 ? { firedWaits: fired } : {})
      }
    }
  }),
  defineMethod({
    name: 'automation.show',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationId,
    // Return optional owner metadata for CLI mutations; older hosts omit it and older clients ignore it.
    handler: async (params, context) => {
      const { runtime } = context
      // Fork (BAD-1499): an ended wait stays readable for 7 days after the store drops it.
      const ended = await forkEndedWaitShow(runtime, params.id)
      if (ended) {
        return { ...ended, automation: automationForClient(ended.automation, context) }
      }
      const automation = automationForClient(
        runtime.showAutomation(params.id, params.expectedOwner),
        context
      )
      const owner = runtime.automationOwnerPrecondition(params.id)
      return owner ? { automation, owner } : { automation }
    }
  }),
  defineMethod({
    name: 'automation.create',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationCreate,
    handler: async (
      { callerSessionId, runsInDefault, waitInCallerChat, ownerToken, ...params },
      context
    ) => {
      refuseFromLookAround(callerSessionId, context)
      const caller = chatOfCaller(callerSessionId, context)
      // Fork (BAD-1129): who made it, recorded on the automation for every run's label.
      const maker = await forkAutomationMakerOfCaller(
        context,
        callerSessionId,
        ownerToken,
        ownerTokenStore
      )
      const inChat =
        params.bot &&
        (runsInDefault ||
          (params.once && (waitInCallerChat || (params.bot.runsIn === 'chat' && !params.bot.chat))))
          ? await targetInCallerChat(context.runtime, caller, params.bot, Boolean(params.once))
          : params.bot
      const bot = inChat && withCallerHome(context.runtime, caller, inChat)
      assertBotGroupRoomAutomationCaller(bot, caller, context)
      const { plugin } = context
      const input = { ...params, bot }
      const automation = await runAsForkAutomationMaker(maker, () =>
        plugin
          ? context.runtime.createAutomation(
              // Provenance comes from the in-process caller only; params cannot claim it.
              { ...input, createdBy: { kind: 'plugin', pluginKey: plugin.key, name: plugin.name } },
              undefined,
              // A plugin disabled while the target resolved must not leave an automation it owns.
              plugin.assertActive
            )
          : context.runtime.createAutomation(input)
      )
      recordAutomationSavedCard(caller, 'created', automation)
      return { automation: automationForClient(automation, context) }
    }
  }),
  defineMethod({
    name: 'automation.update',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationUpdate,
    handler: async (params, context) => {
      refuseFromLookAround(params.callerSessionId, context)
      const caller = chatOfCaller(params.callerSessionId, context)
      assertBotGroupRoomAutomationCaller(params.updates.bot, caller, context)
      const expectedOwner = mutationOwner(params.id, params.expectedOwner, context)
      const current = context.runtime.showAutomation(params.id, expectedOwner)
      assertBotGroupRoomAutomationCaller(current.bot, caller, context)
      // Fork (BAD-1129, BAD-1131): an edit of how it behaves records its caller as the maker.
      const maker = await forkAutomationMakerOfCaller(
        context,
        params.callerSessionId,
        params.ownerToken,
        ownerTokenStore
      )
      // Fork (BAD-1542): an agent edits, enables or disables only its own bot's or chat's.
      // BAD-1592: an edit a person allowed keeps the maker and records the editor.
      const automation = await forkAutomationChangeAs(context, maker, params.id, 'edit', () =>
        context.runtime.updateAutomation(params.id, params.updates, {
          expectedOwner,
          destination: params.destination,
          expectedWorkspaceMode: params.expectedWorkspaceMode,
          unchangedSince: current
        })
      )
      recordAutomationSavedCard(caller, 'updated', automation)
      return { automation: automationForClient(automation, context) }
    }
  }),
  defineMethod({
    name: 'automation.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationId,
    handler: async (params, context) => {
      // Fork (BAD-1542): an agent removes only an automation its own bot or chat made.
      await forkAutomationChangeGate(context, params, 'remove')
      return deleteAutomationRecordingCancelledWait(
        context.runtime,
        params.id,
        mutationOwner(params.id, params.expectedOwner, context)
      )
    }
  }),
  defineMethod({
    name: 'automation.runNow',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationRunNow,
    handler: async (params, context) => {
      // Fork (BAD-1542): an agent runs only an automation its own bot or chat made.
      await forkAutomationChangeGate(context, params, 'run')
      const caller = chatOfCaller(params.callerSessionId, context)
      // Fork (BAD-1543): an agent's Run now is held by Pause all and the caps; a person's is not.
      const run = await runAsForkManualRunAsker(forkManualRunAsker(context), () =>
        context.runtime.runAutomationNow(
          params.id,
          mutationOwner(params.id, params.expectedOwner, context),
          caller ? { sessionId: caller } : undefined
        )
      )
      // Fork (BAD-1097): only a person's window or phone, never an agent's CLI, resets the agent event streak.
      if (isPersonCaller(context)) {
        noteAgentEventPersonRun(params.id)
      }
      return { run }
    }
  }),
  defineMethod({
    name: 'automation.cancelRun',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationRunCancel,
    handler: async (params, context) => {
      // Fork (BAD-1592): an agent cancels a run only of an automation its own bot or chat made.
      await forkAutomationChangeGate(context, { ...params, id: params.automationId }, 'cancel')
      return {
        run: await context.runtime.cancelAutomationRun(
          params.automationId,
          params.runId,
          mutationOwner(params.automationId, params.expectedOwner, context)
        )
      }
    }
  }),
  defineMethod({
    name: 'automation.runs',
    permission: 'workspace',
    share: 'not-shared',
    params: AutomationRuns,
    // Fork (BAD-848, BAD-1499): an ended wait's runs, and the close decisions on each run.
    handler: forkAutomationRunsHandler(async (params, { runtime, requestId }) => {
      const waitingDeps = { terminals: runtime }
      if (params.runId !== undefined) {
        if (!params.automationId) {
          throw new Error('A run id requires an automation id.')
        }
        return {
          run: await attachAutomationRunWaiting(
            runtime.showAutomationRun(params.automationId, params.runId, params.expectedOwner),
            waitingDeps
          )
        }
      }
      if (params.preview) {
        const page = runtime.listAutomationRunsPage(
          params.automationId,
          params.expectedOwner,
          params.limit,
          params.cursor
        )
        return previewAutomationRunsPage(
          {
            ...page,
            runs: await attachAutomationRunsWaiting(page.runs, waitingDeps)
          },
          remoteRpcContentBudget(requestId ?? '')
        )
      }
      if (params.limit !== undefined || params.cursor !== undefined) {
        const page = runtime.listAutomationRunsPage(
          params.automationId,
          params.expectedOwner,
          params.limit,
          params.cursor
        )
        return {
          ...page,
          runs: await attachAutomationRunsWaiting(page.runs, waitingDeps)
        }
      }
      return {
        runs: await attachAutomationRunsWaiting(
          runtime.listAutomationRuns(params.automationId, params.expectedOwner),
          waitingDeps
        )
      }
    })
  })
]
