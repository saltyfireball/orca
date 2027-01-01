// Automation limit hold (FORK.md, BAD-1332): the hold's ports, bound to this process's automation
// service, store, accounts snapshot, bots and orchestration mailbox. Called by
// createRuntimeAutomationService, on the desktop and the headless server alike. Keep electron out.
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationService } from '../../automations/automation-service'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { botForFreshRun, resolveBotAutomationRunTarget } from '../../automations/bot-run-target'
import { captureLegacyRunTarget } from '../../automations/ownership/run-target-resolution'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botHomeMailSession } from '../../bots/chats/bot-mail-chat'
import { runAsOrcaAutomationMaker } from '../automation-maker/automation-maker-scope'
import { setForkWakeLimitFire } from '../wake-limit/wake-limit-live'
import { automationAccountState } from './automation-account-state'
import { forkChatRunAgent } from './chat-run-agent'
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
    ? runtime.parts.bots.records.list().find((entry) => entry.id === automation.bot?.botId)
    : undefined
  if (bot) {
    const to = `orca_session_id:${await botHomeMailSession(runtime, bot)}`
    runtime.parts.orchestration.getOrchestrationDb().messages.insertMessage({
      from: AUTOMATION_LIMIT_HOLD_SENDER,
      to,
      type: 'status',
      subject: notice.subject,
      body: notice.body
    })
    try {
      runtime.parts.mail.notifyMessageArrived(to, 'status')
    } catch {
      // The mail is stored: the chat's next check finds it.
    }
    return
  }
  runtime.parts.events.mobileNotifications.dispatchOwnerNotice(
    { id: `automation-signed-out:${automation.id}`, title: notice.subject, body: notice.body },
    runtime.parts.host.requireStore().getSettings().notifications
  )
}

/** The one run a usage-limit hold fires at its reset, checked as a scheduled run is. It reads the
 *  service's own parts by name (type-checked), as automation-service.ts sits at max-lines (BAD-1640). */
async function fireHeldRun(
  service: AutomationService,
  automationId: string,
  event: AutomationRunEvent | undefined
): Promise<AutomationRun> {
  const store = service['store']
  const listed = store.listAutomations().find((entry) => entry.id === automationId)
  if (!listed) {
    throw new Error('Automation not found.')
  }
  const automation = captureLegacyRunTarget(store, listed, service['allowRemoteHostScheduling'])
  const run = await service['runs'].createRun(automation, Date.now(), 'scheduled', event)
  const target = service['resolveTarget'](automation)
  service['launchInLane'](automation, run, target, service['dispatchGeneration'])
  return run
}

/** BAD-2253: as the launch picks it (bot-automation-launch.ts): a new conversation follows the bot's
 *  confirmed Home pick before its next message there saves it, unless the automation has its own agent.
 *  BAD-2359: a run in an existing chat goes on that chat's agent. */
async function runAgentOf(
  store: Store,
  runtime: OrcaRuntimeService,
  { agentId, bot }: Pick<Automation, 'agentId' | 'bot'>
): Promise<string> {
  if (!bot || (bot.runsIn === 'new' && bot.agentSetup)) {
    return agentId
  }
  const target = resolveBotAutomationRunTarget(store, bot)
  if (!target.ok) {
    return agentId
  }
  return bot.runsIn === 'chat'
    ? ((await forkChatRunAgent(runtime, target.bot, bot)) ?? agentId)
    : botForFreshRun(target, getStructuredAgentSessionHost()?.deps.store).agent
}

export function bindForkAutomationLimitHold(
  service: AutomationService,
  store: Store,
  runtime: OrcaRuntimeService
): void {
  setForkAutomationLimitHoldPorts({
    runAgent: (automation) => runAgentOf(store, runtime, automation),
    account: async (provider) =>
      automationAccountState(await runtime.parts.host.accounts.getSnapshot(), provider),
    fire: (automationId: string, event: AutomationRunEvent | undefined) =>
      fireHeldRun(service, automationId, event),
    switchOff: (automationId) => {
      // BAD-2103: Orca's own switch-off, whatever call this check runs under.
      runAsOrcaAutomationMaker(() => store.updateAutomation(automationId, { enabled: false }))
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
  // BAD-2210: a bot automation's webhook call the wake limit kept starts the same way.
  setForkWakeLimitFire((automationId, event) => fireHeldRun(service, automationId, event))
  setForkAutomationLimitStopNote(async (run, resetsAt) => {
    // Only a run still open is noted; a final result already recorded stands.
    const current = store.listAutomationRuns(run.automationId).find((entry) => entry.id === run.id)
    if (current?.status === 'dispatched') {
      await service.markDispatchResult(automationLimitStoppedResult(current, resetsAt))
    }
  })
}
