// The owner's view of a bot's whole chat tree (FORK.md "Auto-close finished bot chats"): what the
// fork's chat close, cleanup and older-chats pages read. Upstream's `bots.chatTree` builds the same
// view per reader since v1.4.291 (BAD-1472).
import type { BotChatTreeRead } from '../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotChatTreeParams } from '../../../shared/rpc-contract/bots-params'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readSharedBotChatTreeParts } from '../../bots/chat-tree/bot-chat-tree-host'
import { botChatTreeForViewer } from '../../bots/chat-tree/bot-chat-tree-viewer'

export async function readSharedBotChatTree(
  runtime: OrcaRuntimeService,
  params: BotChatTreeParams
): Promise<BotChatTreeRead> {
  const parts = await readSharedBotChatTreeParts(runtime, params)
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId) ?? {}
  return botChatTreeForViewer(
    parts.tree,
    { bot, person: 'owner' },
    { page: params.chatId !== undefined }
  )
}
