// Fork (BAD-1097, FORK.md "Agent event triggers"): binds the agent.* source to the runtime's chat
// host (followed across host changes) and terminal agent transitions, beside the scheduler. BAD-1126:
// also the feed behind `orca agent events`, and the bot notice when a limit trips.
import type { AutomationService } from '../../automations/automation-service'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hostChainMaxDepth } from '../../automations/automation-chain-runs'
import { agentRunParentOf } from '../agent-guards/agent-guards-run-index'
import { AgentEventSource } from './agent-event-source'
import {
  AgentEventLedger,
  agentEventLedgerPath,
  setActiveAgentEventLedger
} from './agent-event-ledger'
import { AgentEventFeed, agentEventFeedPath, setActiveAgentEventFeed } from './agent-event-feed'
import { mailAgentEventNotice } from './agent-event-trip-notice'
import { forkLocalWorkspaceFolder } from '../workspace-folder/workspace-folder-path'
import { botMailSession } from '../../bots/chats/bot-mail-chat'
import { runtimeBotChats } from '../../bots/chats/bot-chat-session'

export function installAgentEventTriggers(
  service: Pick<AutomationService, 'stop'>,
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns' | 'getBots' | 'getSettings'>,
  runtime: OrcaRuntimeService
): void {
  const ledger = new AgentEventLedger(agentEventLedgerPath())
  setActiveAgentEventLedger(ledger)
  const feed = new AgentEventFeed(agentEventFeedPath())
  setActiveAgentEventFeed(feed)
  const source = new AgentEventSource({
    ledger,
    feed,
    mailBot: (botId, notice) =>
      mailAgentEventNotice(
        {
          db: runtime.parts.orchestration.getOrchestrationDb(),
          sessionOf: async (id) => {
            const bot = runtime.parts.bots.records.list().find((entry) => entry.id === id)
            if (!bot) {
              return null
            }
            const home = await runtimeBotChats(runtime).ensure(bot.id, 'owner')
            return botMailSession(runtime, bot, home)
          },
          notify: (to, type) => runtime.parts.mail.notifyMessageArrived(to, type)
        },
        botId,
        notice
      ),
    automations: () => store.listAutomations(),
    runsOf: (automationId) => store.listAutomationRuns(automationId),
    bots: () => store.getBots(),
    runForEvent: (automationId, event, gate) =>
      runtime.parts.commands.automations.runForEvent(automationId, event, gate),
    maxDepth: () => hostChainMaxDepth(store.getSettings()),
    parentOf: agentRunParentOf,
    now: () => Date.now()
  })
  const followChats = () => {
    const host = getStructuredAgentSessionHost()
    return host?.subscribeTurnCompletions({
      id: 'fork-agent-event-triggers',
      includePrompts: true,
      emit: (event) => void source.chatEvent(host, event).catch(() => undefined)
    })
  }
  let stopChats = followChats()
  const stopHost = onStructuredAgentSessionHostChanged(() => {
    stopChats?.()
    stopChats = followChats()
  })
  const stopPanes = runtime.parts.agents.agentTransitions.subscribe((change) => {
    void source
      .terminalChange(change, {
        latestRow: (paneKey) => runtime.parts.agents.agentTransitions.latestRow(paneKey),
        handleOf: (paneKey) => runtime.parts.records.getTerminalHandleForPaneKey(paneKey),
        folderOf: forkLocalWorkspaceFolder
      })
      .catch(() => undefined)
  })
  const stop = service.stop.bind(service)
  service.stop = () => {
    stopPanes()
    stopHost()
    stopChats?.()
    void ledger.flush()
    setActiveAgentEventFeed(null)
    stop()
  }
}
