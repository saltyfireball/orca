// Limit stops (FORK.md, BAD-1266): the Home chat notice's ports, bound to this process's chat host,
// bots and orchestration mailbox. Keep electron out of this file.
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { botMailSession } from '../../bots/chats/bot-mail-chat'
import { runtimeBotChats } from '../../bots/chats/bot-chat-session'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readHeldMessageCount } from './limit-stop-read'
import type { LimitStopNoticePorts } from './limit-stop-notice'

/** Orca's own sender for the notice, as the agent-event notice has its own. */
export const LIMIT_STOP_NOTICE_SENDER = 'orca:limits'

export function limitStopNoticePorts(
  runtime: OrcaRuntimeService,
  shared: Pick<LimitStopNoticePorts, 'isClaude' | 'candidates'>
): LimitStopNoticePorts {
  return {
    ...shared,
    now: Date.now,
    heldMail: async (id) => {
      const host = getStructuredAgentSessionHost()
      return host ? readHeldMessageCount(host, id) : 0
    },
    continuesAt: (id, cut) => {
      const published = getStructuredAgentSessionHost()?.readStatusSummary(id)?.usageLimitContinue
      return published?.turnItemId === cut.turnItemId && published.state === 'scheduled'
        ? (published.continueAt ?? published.resetsAt)
        : null
    },
    home: async (id) => {
      const record = getStructuredAgentSessionHost()?.deps.store.getRecord(id)
      const bot = botOfHomeWorkspace(
        runtime.parts.bots.records.list(),
        record?.location.workspaceId
      )
      if (!bot) {
        return null
      }
      const home = await runtimeBotChats(runtime).ensure(bot.id, 'owner')
      return botMailSession(runtime, bot, home)
    },
    rootOf: (id) =>
      isOrcaSessionId(id)
        ? createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())(id)
        : id,
    chatName: (id) =>
      getStructuredAgentSessionHost()?.readStatusSummary(id)?.conversationName?.trim() || 'A chat',
    mail: (homeSessionId, notice) => {
      const to = `orca_session_id:${homeSessionId}`
      runtime.parts.orchestration.getOrchestrationDb().messages.insertMessage({
        from: LIMIT_STOP_NOTICE_SENDER,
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
    }
  }
}
