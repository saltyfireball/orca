// Worker archive (FORK.md, BAD-669, BAD-1031): the bot that started a worker. The chat or pane
// that started it names the bot: by the bot chat index, else by the folder the chat ran in (a bot's
// home). A workspace with no such creator falls back to its lineage parent. Used for this host's
// own workers and, on the machine that started them, for workers that ran on a paired server.
import type { ForkRuntimeParts } from '../runtime-parts'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../shared/bot-types'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { WorkerWorkspaceRecord } from './worker-archive-query'
import { readStartedByBotNames } from './worker-started-by-bot'

export type WorkerArchiveBotRef = { id: string; name: string }

export type CreatorBotOf = (creator: {
  sessionId: string | null
  paneKey: string | null
}) => WorkerArchiveBotRef | null

type BotRuntime = ForkRuntimeParts<{ bots: 'records'; host: 'requireStore' }> &
  Partial<ForkRuntimeParts<{ orchestration: 'getOrchestrationDb' }>> & {
    parts: {
      bots: {
        botChatTreeIndex?: {
          botOfSession: (sessionId: string) => string | null
          botOfPane: (paneKey: string) => string | null
          botOfWorktree?: (worktreeId: string) => string | null
        } | null
      }
    }
  }

/** The bot of the chat or pane that started a worker, read once per pass. */
export function makeCreatorBotOf(runtime: BotRuntime): CreatorBotOf {
  const bots = runtime.parts.bots.records?.list() ?? []
  const records = readAgentSessionRecordStore()
  const homes = new Map<string, Bot>(
    bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot])
  )
  const byId = (id: string | null | undefined): WorkerArchiveBotRef | null => {
    const bot = id ? bots.find((entry) => entry.id === id) : undefined
    return bot ? { id: bot.id, name: bot.name } : null
  }
  return ({ sessionId, paneKey }) => {
    if (bots.length === 0) {
      return null
    }
    const indexed =
      (sessionId ? byId(runtime.parts.bots.botChatTreeIndex?.botOfSession(sessionId)) : null) ??
      (paneKey ? byId(runtime.parts.bots.botChatTreeIndex?.botOfPane(paneKey)) : null)
    if (indexed) {
      return indexed
    }
    const workspace = sessionId ? records?.getRecord(sessionId)?.location.workspaceId : undefined
    const bot = workspace ? homes.get(workspace) : undefined
    return bot ? { id: bot.id, name: bot.name } : null
  }
}

/** The bot whose home started the worker: by the chat that started it, else by lineage. */
export function makeBotOf(runtime: BotRuntime) {
  const creatorBot = makeCreatorBotOf(runtime)
  const bots = runtime.parts.bots.records?.list() ?? []
  const store = runtime.parts.host.requireStore?.()
  // BAD-1038: a paired machine named the bot that started the worker here.
  const db = runtime.parts.orchestration.getOrchestrationDb?.()
  const recorded = db ? readStartedByBotNames() : new Map<string, string>()
  return (record: WorkerWorkspaceRecord): WorkerArchiveBotRef | null => {
    for (const dispatch of record.dispatches) {
      const name = recorded.get(dispatch.dispatchId)
      if (name) {
        const known = bots.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
        return { id: known?.id ?? name, name: known?.name ?? name }
      }
    }
    if (bots.length === 0) {
      return null
    }
    for (const dispatch of record.dispatches) {
      const bot = creatorBot({
        sessionId: dispatch.creatorSessionId,
        paneKey: dispatch.creatorPaneKey
      })
      if (bot) {
        return bot
      }
    }
    const parent = store?.getWorkspaceLineage?.(
      worktreeWorkspaceKey(record.worktreeId)
    )?.parentWorkspaceKey
    const bot = parent
      ? bots.find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === parent)
      : undefined
    return bot ? { id: bot.id, name: bot.name } : null
  }
}
