// Token usage (FORK.md, BAD-1367): what main hands the scan worker about Orca's own records. All of
// it is in memory already (the bot list and the chat records); the databases the worker reads by
// path. Keep electron out of this file (the headless server bundles it).
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { orchestrationDbFile } from '../../runtime/orchestration/db/orchestration-db-file'
import { botItemsStoreFile } from '../../bots/items/bot-items-input'
import type { TokenUsageFacts } from './token-usage-owners'

export const TOKEN_USAGE_CACHE_FILE_NAME = 'fork-token-usage-cache.json'

/** The parts of a chat record it reads (an AgentSessionRecord has them). */
export type TokenUsageFactRecord = {
  sessionId: string
  providerHandleChain: readonly { handle: { agent: string; nativeId: string } }[]
  location: { workspaceId: string }
  conversationName?: string
  conversationNameSource?: 'user'
}

export function tokenUsageFacts(input: {
  bots: readonly Pick<Bot, 'id' | 'name' | 'folder' | 'folderWorkspaceId'>[]
  records: readonly TokenUsageFactRecord[]
  userDataPath: string
  botsRoot: string
}): TokenUsageFacts {
  return {
    bots: input.bots.map((bot) => ({
      id: bot.id,
      name: bot.name,
      homeWorkspaceKey: folderWorkspaceKey(bot.folderWorkspaceId),
      homePath: join(input.botsRoot, bot.folder)
    })),
    sessions: input.records.flatMap((record) => {
      const native = record.providerHandleChain
        .filter((link) => link.handle.agent === 'claude')
        .map((link) => link.handle.nativeId)
      if (native.length === 0) {
        return []
      }
      const name = record.conversationNameSource === 'user' ? record.conversationName?.trim() : ''
      return [
        {
          orca: record.sessionId,
          native,
          workspaceId: record.location.workspaceId || null,
          ...(name ? { name: name.slice(0, 120) } : {})
        }
      ]
    }),
    orchestrationDb: orchestrationDbFile(input.userDataPath),
    botItemsDb: botItemsStoreFile(input.userDataPath)
  }
}

/** Claude Code's own folder plus every config folder Orca knows (accounts, observed folders). */
export function tokenUsageRoots(profileDirs: readonly string[]): string[] {
  return [...new Set([join(homedir(), '.claude', 'projects'), ...profileDirs])]
}
