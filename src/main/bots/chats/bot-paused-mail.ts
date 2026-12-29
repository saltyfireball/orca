// A paused bot's own chats take no orchestration mail; resuming delivers what they held.
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { StructuredSessionMail } from '../../runtime/orchestration/mailbox/routing/structured-session-mail'
import type { BotController } from '../core/bot-controller'
import { isBotOwnChat } from './bot-own-chat'
import { botOfSession } from './bot-session-tabs'
import { forkPauseAllHoldsBotMail } from '../../fork/pause-all/pause-all-bot-mail'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

type BotMailRuntime = {
  parts: {
    bots: { records: Pick<BotController, 'list'> }
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
  }
}

/** Whether `sessionId` is one of a paused bot's own chats: its mail waits unread until the bot is
 *  resumed. Workers running in the bot's home keep taking theirs. */
export function pausedBotChatHoldsMail(runtime: BotMailRuntime, sessionId: string): boolean {
  // Fork (BAD-818): Pause all holds every bot chat's mail, and room member chats', until resume-all.
  if (forkPauseAllHoldsBotMail(runtime, sessionId)) {
    return true
  }
  return pausedBotOfOwnChat(runtime, sessionId) !== null
}

/** The paused bot whose own chat `sessionId` is, by its own pause (not Pause all). Fork (BAD-1439):
 *  an agent's `orca agent send` and `orca chat continue` read it too. */
export function pausedBotOfOwnChat(runtime: BotMailRuntime, sessionId: string): Bot | null {
  const bot = botOfSession(runtime.parts.bots.records, sessionId)
  if (!bot?.paused) {
    return null
  }
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(sessionId)
  return store &&
    record &&
    isBotOwnChat(record, runtime.parts.orchestration.getOrchestrationDb(), store)
    ? bot
    : null
}

/** On resume a bot's chats take the mail they held as after any busy period: each gets its idle
 *  edge's redrive, and its queue looks again at the cards it walked past. */
export function releaseHeldBotMail(
  runtime: BotMailRuntime & {
    parts: { mail: { structuredSessionMail: Pick<StructuredSessionMail, 'redrive'> } }
  },
  bot: Pick<Bot, 'id'>
): void {
  const store = readAgentSessionRecordStore()
  if (!store) {
    return
  }
  const bots = runtime.parts.bots.records.list()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  for (const record of store.listRecords()) {
    if (
      botOfHomeWorkspace(bots, record.location.workspaceId)?.id === bot.id &&
      isBotOwnChat(record, db, store)
    ) {
      runtime.parts.mail.structuredSessionMail.redrive(record.sessionId)
      getStructuredAgentSessionHost()?.queued.refresh(record.sessionId)
    }
  }
}
