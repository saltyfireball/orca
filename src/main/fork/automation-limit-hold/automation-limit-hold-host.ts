// Automation limit hold (FORK.md, BAD-1332): the hold's ports, bound to this process's automation
// service, store, accounts snapshot, bots and orchestration mailbox. Called by
// createRuntimeAutomationService, on the desktop and the headless server alike. Keep electron out.
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationService } from '../../automations/automation-service'
import { botHomeMailSession } from '../../bots/bot-mail-chat'
import { automationAccountState } from './automation-account-state'
import { setForkAutomationLimitHoldPorts } from './automation-limit-hold'
import {
  automationLimitStoppedResult,
  setForkAutomationLimitStopNote
} from './automation-limit-stop-note'

/** Orca's own sender for the switch-off notice, as the limit-stop notice has its own. */
export const AUTOMATION_LIMIT_HOLD_SENDER = 'orca:automations'

async function tellOwner(
  runtime: OrcaRuntimeService,
  automation: Automation,
  notice: { subject: string; body: string }
): Promise<void> {
  const bot = automation.bot
    ? runtime.bots.list().find((entry) => entry.id === automation.bot?.botId)
    : undefined
  if (bot) {
    const to = `orca_session_id:${await botHomeMailSession(runtime, bot)}`
    runtime.getOrchestrationDb().insertMessage({
      from: AUTOMATION_LIMIT_HOLD_SENDER,
      to,
      type: 'status',
      subject: notice.subject,
      body: notice.body
    })
    try {
      runtime.notifyMessageArrived(to, 'status')
    } catch {
      // The mail is stored: the chat's next check finds it.
    }
    return
  }
  runtime.dispatchOwnerNotice(
    { id: `automation-signed-out:${automation.id}`, title: notice.subject, body: notice.body },
    runtime.requireStore().getSettings().notifications
  )
}

export function bindForkAutomationLimitHold(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): void {
  setForkAutomationLimitHoldPorts({
    account: async (provider) =>
      automationAccountState(await runtime.getAccountsSnapshot(), provider),
    fire: (automationId: string, event: AutomationRunEvent | undefined) =>
      service.forkFireHeldRun(automationId, event),
    switchOff: (automationId) => {
      store.updateAutomation(automationId, { enabled: false })
      service.publishAutomationsChanged()
    },
    tellOwner: (automation, notice) => {
      void tellOwner(runtime, automation, notice).catch((error: unknown) =>
        console.warn('[fork automation limit hold] owner notice failed:', error)
      )
    },
    listAutomations: () => store.listAutomations(),
    listRuns: (automationId) => store.listAutomationRuns(automationId)
  })
  setForkAutomationLimitStopNote(async (run, resetsAt) => {
    // Only a run still open is noted; a final result already recorded stands.
    const current = store.listAutomationRuns(run.automationId).find((entry) => entry.id === run.id)
    if (current?.status === 'dispatched') {
      await service.markDispatchResult(automationLimitStoppedResult(current, resetsAt))
    }
  })
}
