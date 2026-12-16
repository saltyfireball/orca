// Fork hooks for automations.ts, which sits at max-lines: the change gate of remove and Run now
// (BAD-1542), the saver's permission mode gate (BAD-1894), and one wrapper around upstream's
// `automation.runs` handler that reads an ended wait's runs, kept 7 days after the store dropped
// them (BAD-1499), and puts the chat tab auto-close sweep's last decision on each run (BAD-848).
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { previewAutomationRunsPage } from '../automations/automation-runs-preview-page'
import { forkEndedWaitRunsRead } from '../../../../fork/ended-waits/ended-wait-reads'
import { withAutomationRunCloseDecisions } from '../../../../fork/automation-run-close/automation-run-close-decisions'
import { forkAutomationMakerOfCaller } from '../../../../fork/automation-maker/automation-maker-caller'
import {
  forkRequireAutomationChangeRight,
  type AutomationChangeAction
} from '../../../../fork/automation-maker/automation-change-caller'
import { ownerTokenStore } from './fork-owner-token'
import { forkAutomationPermissionPerson } from '../../../../fork/pairing-person/automation-permission-person'

/** Fork (BAD-1542): the caller as an edit would record it, checked against the automation's maker. */
export async function forkAutomationChangeGate(
  context: RpcContext,
  params: { id: string; callerSessionId?: string; ownerToken?: string },
  action: AutomationChangeAction
): Promise<void> {
  // BAD-1858: the owner token lets an owner's launchd, systemd or cron job through.
  const caller = await forkAutomationMakerOfCaller(
    context,
    params.callerSessionId,
    params.ownerToken,
    ownerTokenStore
  )
  await forkRequireAutomationChangeRight(context, caller, params.id, action)
}

/** Fork (BAD-1129, BAD-1894): who saves the automation, once an agent's permission mode wider than
 *  the owner's default has a person's yes. Throws the refusal; nothing is saved. */
export async function forkAutomationSaveMaker(
  context: RpcContext,
  callerSessionId: string | undefined,
  ownerToken: string | undefined,
  input: Parameters<typeof forkAutomationPermissionPerson>[2],
  current?: Parameters<typeof forkAutomationPermissionPerson>[3]
) {
  const maker = await forkAutomationMakerOfCaller(
    context,
    callerSessionId,
    ownerToken,
    ownerTokenStore
  )
  await forkAutomationPermissionPerson(context, maker, input, current)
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
