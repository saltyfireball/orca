import { AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY } from '#shared/automations/automation-runtime-capabilities'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import type { AutomationOwnerPrecondition } from '#shared/automations/ownership/automation-owner-precondition'
import { remoteRpcContentBudget } from '#shared/remote-runtime/rpc/remote-rpc-content-budget'
import { SHARE_BY_AUTOMATION, SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopedView } from '../../../../bots/team-share/bot-share-scoped-view'
import { MEMBER_FILTERED, MEMBER_SCOPED } from '../../callers/rpc-method-callers'
import { defineMethod, type RpcContext, InvalidArgumentError } from '../../core'
import { previewAutomationRunsPage } from './automation-runs-preview-page'
import * as fork from '../fork/fork-automations-method-hooks'
import {
  attachAutomationRunsWaiting,
  attachAutomationRunWaiting
} from '../../../../automations/observation/automation-run-waiting'
import {
  AutomationCreate,
  AutomationId,
  AutomationList,
  AutomationRerun,
  AutomationRunNow,
  AutomationRunRef,
  AutomationRuns,
  AutomationUpdate
} from '#shared/rpc-contract/automations/automation-params'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { recordAutomationSavedCard } from '../../../automation-saved-card'
import { deleteAutomationRecordingCancelledWait } from '../../../../bots/automations/bot-wait-cancel'
import { LOOK_AROUND_REFUSAL } from '../../../../bots/bot-look-around-policy'
import { automationForClient, rulesFromClient } from '../../automation-rules-for-client'
import {
  assertBotGroupRoomAutomationCaller,
  targetInCallerChat,
  editedFor,
  refuseCheckFromAnother,
  whoChanges,
  withCallerHome,
  withWhomItIsFor
} from './runs-in-caller-chat'
import { editedTarget, resultPlaceAskers } from './result-place-askers'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { isAgentCommand } from '../../callers/agent-command'
import { refuseStartInStoppedDistro } from '../workspaces/agent-start-stopped-distro'
import { rememberClientWrite } from '../client-writes/client-write-answers'
import { firedWaits, hearingNotes, triggerOmissions } from './automation-trigger-omissions'
import { pausedBotAutomationIds } from './automation-paused-bot-ids'
import { withLiveBotChatTitle } from './live-bot-chat-title'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  assertWslMoveAutomationRunsHere,
  withoutWslMoveHostHeldAutomations
} from '../../../../persistence/moving-wsl-projects/quiescence/wsl-move-host-held-automations'

const userDataPath = (): string => getAppEnvironment().getPath('userData')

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
  return context.runtime.parts.commands.automations.ownerPrecondition(id) ?? undefined
}

/** The chat Orca verified the call came from, else the one it names. A session id names a chat only on
 *  its own host, so a paired client's claim names none. */
function chatOfCaller(
  callerSessionId: string | undefined,
  context: Pick<RpcContext, 'pairedDeviceId' | 'orchestrationCaller'>
): string | undefined {
  return context.pairedDeviceId === undefined
    ? (sessionCallerOf(context.orchestrationCaller)?.sessionId ?? callerSessionId)
    : undefined
}

const isPause = (updates: { enabled?: boolean }): boolean =>
  updates.enabled === false && Object.keys(updates).length === 1

/** A look-around run only reads, so it can't make or change automations. */
function refuseFromLookAround(callerSessionId: string | undefined, context: RpcContext): void {
  const caller = chatOfCaller(callerSessionId, context)
  if (caller && context.runtime.parts.bots.lookAround?.botOfLook(caller)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
}

export const AUTOMATION_METHODS = [
  defineMethod({
    name: 'automation.list',
    permission: 'workspace',
    share: SHARE_SCOPED,
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: AutomationList,
    // The projection retains `automations`, so old clients ignore the added owner metadata.
    handler: async (
      params,
      context
    ): Promise<Extract<RpcResultByMethod['automation.list'], AutomationListResult>> => {
      // User-facing only: internal sweeps read the unfiltered list.
      const all = withoutWslMoveHostHeldAutomations(
        context.runtime.parts.commands.automations.listForScope(params),
        userDataPath
      )
      const listed = botShareScopedView(context)?.['automation.list'](all) ?? all
      const fired = firedWaits(context.runtime, listed.automations)
      return {
        ...listed,
        ...(await triggerOmissions(context, listed.automations, fired)),
        ...pausedBotAutomationIds(context, listed.automations),
        automations: listed.automations.map((entry) =>
          automationForClient(withLiveBotChatTitle(entry, context.runtime), context)
        ),
        ...(fired.length > 0
          ? ({ firedWaits: fired } satisfies AddedReplyField<
              RpcResultByMethod['automation.list'],
              'firedWaits'
            >)
          : {})
      }
    }
  }),
  defineMethod({
    name: 'automation.show',
    permission: 'workspace',
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: AutomationId,
    // Return optional owner metadata for CLI mutations; older hosts omit it and older clients ignore it.
    handler: async (params, context): Promise<RpcResultByMethod['automation.show']> => {
      const { runtime } = context
      // Fork (BAD-1499): an ended wait stays readable for 7 days after the store drops it.
      const ended = await fork.forkEndedWaitShow(runtime, params.id)
      if (ended) {
        return { ...ended, automation: automationForClient(ended.automation, context) }
      }
      const stored = runtime.parts.commands.automations.show(params.id, params.expectedOwner)
      const automation = automationForClient(withLiveBotChatTitle(stored, runtime), context)
      const owner = runtime.parts.commands.automations.ownerPrecondition(params.id)
      return {
        automation,
        ...(owner
          ? ({ owner } satisfies AddedReplyField<RpcResultByMethod['automation.show'], 'owner'>)
          : {}),
        ...pausedBotAutomationIds(context, [automation]),
        ...(await triggerOmissions(context, [automation]))
      }
    }
  }),
  defineMethod({
    name: 'automation.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AutomationCreate,
    handler: async (
      { callerSessionId, runsInDefault, waitInCallerChat, ownerToken, ...params },
      context
    ): Promise<RpcResultByMethod['automation.create']> => {
      refuseFromLookAround(callerSessionId, context)
      const caller = chatOfCaller(callerSessionId, context)
      if (!params.bot && params.precheck) {
        await refuseCheckFromAnother(context, caller)
      }
      // Fork (BAD-1129): who made it, recorded on the automation for every run's label.
      // BAD-1894: an agent's permission mode wider than the owner's default waits for a person.
      const maker = await fork.forkAutomationSaveMaker(context, callerSessionId, ownerToken, params)
      const inChat =
        params.bot &&
        (runsInDefault ||
          (params.once && (waitInCallerChat || (params.bot.runsIn === 'chat' && !params.bot.chat))))
          ? await targetInCallerChat(context.runtime, caller, params.bot, Boolean(params.once))
          : params.bot
      const theirs = inChat && (await withCallerHome(context.runtime, caller, inChat))
      assertBotGroupRoomAutomationCaller(theirs, caller, context)
      const bot = theirs && (await withWhomItIsFor(context, caller, theirs, params.precheck))
      const { plugin } = context
      const input = { ...params, bot, ...(await resultPlaceAskers(context, caller, bot)) }
      const automation = await fork.runAsForkAutomationMaker(maker, () =>
        plugin
          ? context.runtime.parts.commands.automations.create(
              // Provenance comes from the in-process caller only; params cannot claim it.
              { ...input, createdBy: { kind: 'plugin', pluginKey: plugin.key, name: plugin.name } },
              undefined,
              // A plugin disabled while the target resolved must not leave an automation it owns.
              plugin.assertActive
            )
          : context.runtime.parts.commands.automations.create(input)
      )
      recordAutomationSavedCard(caller, 'created', automation)
      return {
        automation: automationForClient(withLiveBotChatTitle(automation, context.runtime), context),
        ...(await triggerOmissions(context, [automation])),
        ...(await hearingNotes(context, automation))
      }
    }
  }),
  defineMethod({
    name: 'automation.update',
    permission: 'workspace',
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: AutomationUpdate,
    handler: async (params, context): Promise<RpcResultByMethod['automation.update']> => {
      refuseFromLookAround(params.callerSessionId, context)
      const caller = chatOfCaller(params.callerSessionId, context)
      assertBotGroupRoomAutomationCaller(params.updates.bot, caller, context)
      const expectedOwner = mutationOwner(params.id, params.expectedOwner, context)
      const current = context.runtime.parts.commands.automations.show(params.id, expectedOwner)
      assertBotGroupRoomAutomationCaller(current.bot, caller, context)
      // Fork (BAD-1129, BAD-1131): an edit of how it behaves records its caller as the maker.
      const maker = await fork.forkAutomationSaveMaker(
        context,
        params.callerSessionId,
        params.ownerToken,
        params.updates,
        current
      )
      // Fork (BAD-1542): an agent edits, enables or disables only its own bot's or chat's.
      // BAD-1592: an edit a person allowed keeps the maker and records the editor.
      // BAD-2103: its own that a person switched off waits for a person before it goes back on.
      const edited = await editedFor(context, caller, current, params.updates)
      const automation = await fork.forkAutomationEditAs(context, maker, params, async () =>
        context.runtime.parts.commands.automations.update(
          params.id,
          {
            ...params.updates,
            ...edited,
            on: rulesFromClient(current, params.updates, context),
            ...(await resultPlaceAskers(
              context,
              caller,
              // Anyone may pause it: that posts nothing.
              isPause(params.updates) ? undefined : editedTarget(params.updates.bot, current.bot)
            ))
          },
          {
            expectedOwner,
            destination: params.destination,
            expectedWorkspaceMode: params.expectedWorkspaceMode,
            unchangedSince: current
          }
        )
      )
      recordAutomationSavedCard(caller, 'updated', automation)
      return {
        automation: automationForClient(withLiveBotChatTitle(automation, context.runtime), context),
        ...(await triggerOmissions(context, [automation])),
        ...(params.updates.on ? await hearingNotes(context, automation) : {})
      }
    }
  }),
  defineMethod({
    name: 'automation.delete',
    permission: 'workspace',
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: AutomationId,
    // Fork (BAD-1542, BAD-2114): an agent removes only its own; one a person switched off is remembered.
    handler: async (params, context): Promise<RpcResultByMethod['automation.delete']> => {
      const { bot } = context.runtime.parts.commands.automations.show(params.id)
      const claimed = context.orchestrationCompatibilityEvidence?.agentSessionId
      await whoChanges(context, chatOfCaller(claimed, context), bot, 'delete this automation.')
      return fork.forkAutomationRemoval(context, params, () => {
        const owner = mutationOwner(params.id, params.expectedOwner, context)
        return deleteAutomationRecordingCancelledWait(context.runtime, params.id, owner)
      })
    }
  }),
  defineMethod({
    name: 'automation.runNow',
    permission: 'workspace',
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: AutomationRunNow,
    handler: async (params, context): Promise<RpcResultByMethod['automation.runNow']> => {
      refuseFromLookAround(params.callerSessionId, context)
      return rememberClientWrite('automation.runNow', params.clientWriteId, context, async () => {
        // Fork (BAD-1542): an agent runs only an automation its own bot or chat made.
        await fork.forkAutomationChangeGate(context, params, 'run')
        const caller = chatOfCaller(params.callerSessionId, context)
        assertWslMoveAutomationRunsHere(
          context.runtime.parts.commands.automations.show(params.id),
          userDataPath
        )
        // Fork (BAD-1543): an agent's Run now is held by Pause all and the caps; a person's is not.
        // BAD-1097: only a person's window or phone, never an agent's CLI, resets the event streak.
        const agentCall = await isAgentCommand(context)
        const run = await fork.forkManualRun(context, params.id, () =>
          context.runtime.parts.commands.automations.runNow(
            params.id,
            mutationOwner(params.id, params.expectedOwner, context),
            caller ? { sessionId: caller } : undefined,
            agentCall
              ? (places) =>
                  refuseStartInStoppedDistro('This automation would run in', async () => places)
              : undefined
          )
        )
        return { run }
      })
    }
  }),
  // Its own method: an older host refuses it instead of dropping the run id and running for today.
  defineMethod({
    name: 'automation.rerun',
    permission: 'workspace',
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: AutomationRerun,
    handler: async (params, context): Promise<RpcResultByMethod['automation.rerun']> => {
      refuseFromLookAround(context.orchestrationCompatibilityEvidence?.agentSessionId, context)
      return rememberClientWrite('automation.rerun', params.clientWriteId, context, async () => {
        // Fork (BAD-2108): Rerun follows Run now: an agent's own automation only (BAD-1542), its rerun
        // held by Pause all and the caps (BAD-1543), a person's resetting the event streak (BAD-1097).
        await fork.forkAutomationChangeGate(context, { ...params, id: params.automationId }, 'run')
        assertWslMoveAutomationRunsHere(
          context.runtime.parts.commands.automations.show(params.automationId),
          userDataPath
        )
        const run = await fork.forkManualRun(context, params.automationId, () =>
          context.runtime.parts.commands.automations.rerun(
            params.automationId,
            params.runId,
            mutationOwner(params.automationId, params.expectedOwner, context)
          )
        )
        return { run }
      })
    }
  }),
  defineMethod({
    name: 'automation.cancelRun',
    permission: 'workspace',
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: AutomationRunRef,
    handler: async (params, context): Promise<RpcResultByMethod['automation.cancelRun']> => {
      refuseFromLookAround(context.orchestrationCompatibilityEvidence?.agentSessionId, context)
      // Fork (BAD-1592): an agent cancels a run only of an automation its own bot or chat made.
      await fork.forkAutomationChangeGate(context, { ...params, id: params.automationId }, 'cancel')
      return {
        run: await context.runtime.parts.commands.automations.cancelRun(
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
    share: SHARE_BY_AUTOMATION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: AutomationRuns,
    // Fork (BAD-848, BAD-1499): an ended wait's runs, and the close decisions on each run.
    handler: fork.forkAutomationRunsHandler(
      async (params, { runtime, requestId }): Promise<RpcResultByMethod['automation.runs']> => {
        const waitingDeps = { terminals: runtime }
        if (params.runId !== undefined) {
          if (!params.automationId) {
            throw new Error('A run id requires an automation id.')
          }
          return {
            run: await attachAutomationRunWaiting(
              runtime.parts.commands.automations.showRun(
                params.automationId,
                params.runId,
                params.expectedOwner
              ),
              waitingDeps
            )
          }
        }
        if (params.preview) {
          const page = runtime.parts.commands.automations.listRunsPage(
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
            remoteRpcContentBudget(requestId ?? ''),
            params.omitOutput
          )
        }
        if (params.limit !== undefined || params.cursor !== undefined) {
          const page = runtime.parts.commands.automations.listRunsPage(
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
            runtime.parts.commands.automations.listRuns(params.automationId, params.expectedOwner),
            waitingDeps
          )
        }
      }
    )
  })
]
