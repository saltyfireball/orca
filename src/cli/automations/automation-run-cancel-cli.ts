import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { forkAutomationOwnerTokenParam } from '../fork/automation-owner-token'
import type { AutomationShowPayload } from './automation-format'
import { formatAutomationRuns } from './automation-runs-format'

export const AUTOMATION_RUN_CANCEL_HANDLERS: Record<string, CommandHandler> = {
  'automations cancel-run': async ({ flags, client, cwd, json }) => {
    const automationId = getRequiredStringFlag(flags, 'id')
    const runId = getRequiredStringFlag(flags, 'run')
    // The owner fences the cancel as it fences other changes; older hosts omit it.
    const shown = await client.call<AutomationShowPayload>('automation.show', { id: automationId })
    const expectedOwner = shown.result.owner
    const result = await client.call<{ run: AutomationRun }>('automation.cancelRun', {
      automationId,
      runId,
      ...(expectedOwner ? { expectedOwner } : {}),
      // Fork (BAD-1858): an owner's scheduled job passes its token.
      ...(await forkAutomationOwnerTokenParam(flags, cwd))
    })
    printResult(result, json, (value) => formatAutomationRuns({ runs: [value.run] }))
  }
}
