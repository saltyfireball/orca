// Fork hooks for automations.ts, which sits at max-lines: the change gate of remove and Run now
// (BAD-1542), the saver's permission mode gate (BAD-1894), and one wrapper around upstream's
// `automation.runs` handler that reads an ended wait's runs, kept 7 days after the store dropped
// them (BAD-1499), and puts the chat tab auto-close sweep's last decision on each run (BAD-848).
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { previewAutomationRunsPage } from '../automations/automation-runs-preview-page'
import { forkEndedWaitRunsRead } from '../../../../fork/ended-waits/ended-wait-reads'
import { withAutomationRunCloseDecisions } from '../../../../fork/automation-run-close/automation-run-close-decisions'
import { forkAutomationMakerOfCaller } from '../../../../fork/automation-maker/automation-maker-caller'
import {
  forkAutomationChangeAs,
  forkRequireAutomationChangeRight,
  forkRequireAutomationRemakeRight,
  type AutomationChangeAction
} from '../../../../fork/automation-maker/automation-change-caller'
import {
  forkManualRunAsker,
  forkNoteManualRun,
  runAsForkManualRunAsker
} from '../../../../fork/automation-run-caller/manual-run-caller'
import { noteAgentEventPersonRun } from '../../../../fork/agent-events/agent-event-ledger'
import { actingShareScopeOf } from '../../../../bots/team-share/teammate-view-caller'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { ownerTokenStore } from './fork-owner-token'
import { forkAutomationPermissionPerson } from '../../../../fork/pairing-person/automation-permission-person'

// The rest of automations.ts's fork hooks, so it has one import (BAD-1640).
export { forkEndedWaitShow } from '../../../../fork/ended-waits/ended-wait-reads'
export { runAsForkAutomationMaker } from '../../../../fork/automation-maker/automation-maker-scope'
export { forkAutomationEditAs } from '../../../../fork/automation-maker/automation-change-caller'

type ChangeParams = { id: string; callerSessionId?: string; ownerToken?: string }

// BAD-1858: the owner token lets an owner's launchd, systemd or cron job through.
function changeCaller(context: RpcContext, params: ChangeParams) {
  return forkAutomationMakerOfCaller(
    context,
    params.callerSessionId,
    params.ownerToken,
    ownerTokenStore
  )
}

/** Fork (BAD-1542): the caller as an edit would record it, checked against the automation's maker. */
export async function forkAutomationChangeGate(
  context: RpcContext,
  params: ChangeParams,
  action: AutomationChangeAction
): Promise<void> {
  const caller = await changeCaller(context, params)
  await forkRequireAutomationChangeRight(context, caller, params.id, action)
}

/** Run now and Rerun: an agent's or a teammate's (BAD-2323) is held by Pause all and the caps, the
 *  owner's is not (BAD-1543), and only the owner's resets the agent event streak (BAD-1097). */
export async function forkManualRun<T>(
  context: RpcContext,
  automationId: string,
  run: () => T
): Promise<Awaited<T>> {
  const who = forkManualRunAsker(context)
  const started = await runAsForkManualRunAsker(who, run)
  forkNoteManualRun(who, started)
  if (isPersonCaller(context) && !actingShareScopeOf(context.callerScope)) {
    noteAgentEventPersonRun(automationId)
  }
  return started
}

/** Fork (BAD-1542, BAD-2114): a removal the caller may make; an agent's of its own automation that a
 *  person switched off is remembered. */
export async function forkAutomationRemoval<T>(
  context: RpcContext,
  params: ChangeParams,
  remove: () => T
): Promise<Awaited<T>> {
  const caller = await changeCaller(context, params)
  return forkAutomationChangeAs(context, caller, params.id, 'remove', remove)
}

type PermissionInput = Parameters<typeof forkAutomationPermissionPerson>[2]
type WorkFields = Pick<Automation, 'name' | 'prompt' | 'on' | 'rrule' | 'once'>

/** Fork (BAD-1129, BAD-1894): who saves the automation, once an agent's permission mode wider than
 *  the owner's default has a person's yes, and (BAD-2114, BAD-2134) an agent's create or edit that
 *  makes again what a person switched off. Throws the refusal; nothing is saved. */
export async function forkAutomationSaveMaker(
  context: RpcContext,
  callerSessionId: string | undefined,
  ownerToken: string | undefined,
  ...saved:
    | [create: WorkFields & PermissionInput]
    | [edit: Partial<WorkFields> & PermissionInput, current: Automation]
) {
  const maker = await forkAutomationMakerOfCaller(
    context,
    callerSessionId,
    ownerToken,
    ownerTokenStore
  )
  await forkAutomationPermissionPerson(context, maker, saved[0], saved[1])
  await forkRequireAutomationRemakeRight(context, maker, ...saved)
  return maker
}

type RunsParams = Parameters<typeof forkEndedWaitRunsRead>[1]
type RunsContext = { runtime: OrcaRuntimeService; requestId?: string }

/** Upstream's handler, read after an ended wait's runs, with the close decisions on each run. */
export function forkAutomationRunsHandler<
  P extends RunsParams,
  C extends RunsContext,
  R extends Parameters<typeof withAutomationRunCloseDecisions>[0]
>(handler: (params: P, context: C) => Promise<R>) {
  return async (params: P, context: C) => {
    if (params.runId !== undefined && !params.automationId) {
      throw new Error('A run id requires an automation id.')
    }
    const ended = await forkEndedWaitRunsRead(context.runtime, params, (page) =>
      previewAutomationRunsPage(page, remoteRpcContentBudget(context.requestId ?? ''))
    )
    return ended
      ? withAutomationRunCloseDecisions(ended)
      : withAutomationRunCloseDecisions(await handler(params, context))
  }
}
