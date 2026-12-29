// Bot rooms from the CLI (BAD-1092, FORK.md): a member bot's post into its room from outside it (its
// own service, by owner token). The line is the member's, like its mail lines: a request of its own
// whose one turn is already finished, drawn from its saved rows, so the room shows it as the bot's
// reply and later turns quote it. An @Name in it hands off as a member's reply does, under the hop
// limit, the turn cap and Pause all.
import { createHash } from 'node:crypto'
import type { BotGroupMessage, BotGroupTurn } from '../../../shared/bots/groups/bot-group'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { BotFailureError } from '../../../shared/bots/core/bot-failure-copy'
import { botGroupMessageSummary } from '../../bots/groups/bot-group-attachments'
import { handOffGroupMentions } from '../../bots/groups/bot-group-mention-handoffs'
import { botGroupRoomOfSession, type BotGroupRuntime } from '../../bots/groups/bot-group-runtime'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'

export const BOT_ROOM_POST_PREFIX = 'post:'

export class BotRoomPostError extends Error {}

export type BotRoomPostInput = {
  groupId: string
  threadId?: string
  botId: string
  text: string
  requestId?: string
}

/** A short stable key of the caller's request id, or a fresh one. */
function postKey(requestId: string | undefined): string {
  return requestId
    ? createHash('sha256').update(requestId, 'utf8').digest('hex').slice(0, 32)
    : crypto.randomUUID()
}

/** The finished turn the post is drawn as: its turn row and the bot's words. */
export function botRoomPostItems(
  operationId: string,
  text: string,
  at: number
): AgentJournalRenderItem[] {
  const turnItemId = `${operationId}:turn`
  const scope = { kind: 'turn' as const, turnItemId }
  return [
    {
      itemId: turnItemId,
      revision: 1,
      sequence: 0,
      observedAt: at,
      turnScope: scope,
      body: {
        kind: 'turn',
        turnId: operationId,
        state: 'completed',
        outcome: 'success',
        startedAt: at,
        completedAt: at
      }
    },
    {
      itemId: `${operationId}:text`,
      revision: 1,
      sequence: 1,
      observedAt: at,
      turnScope: scope,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text }],
        completedAt: at
      }
    }
  ]
}

/** Stores the post as `botId`'s line in its room, then hands off to the members it names. The
 *  members woken are returned; a repeat of `requestId` returns the post already made, waking none. */
export async function postAsRoomBot(
  groups: BotGroupRuntime,
  input: BotRoomPostInput
): Promise<{ message: BotGroupMessage; woke: string[] }> {
  const key = postKey(input.requestId)
  const id = `${BOT_ROOM_POST_PREFIX}${key}`
  const made = await runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const existing = groups.store.message(id)
    if (existing) {
      if (
        existing.groupId !== input.groupId ||
        existing.threadId !== input.threadId ||
        existing.text !== input.text ||
        existing.author.kind !== 'bot' ||
        existing.author.id !== input.botId
      ) {
        throw new BotFailureError('groupMessageIdReused')
      }
      return { line: existing, fresh: false }
    }
    const room = groups.store.room(input.groupId, input.threadId)
    const bot = groups.runtime.parts.bots.records.list().find((entry) => entry.id === input.botId)
    const member = room.members.find((entry) => entry.botId === input.botId)
    if (!bot || !member) {
      throw new BotRoomPostError(
        `${bot?.name ?? 'That bot'} is not a member of ${room.name}${input.threadId ? "'s thread" : ''}, so it can't post there. Nothing was posted.`
      )
    }
    if (bot.paused) {
      throw new BotRoomPostError(`${bot.name} is paused. Nothing was posted.`)
    }
    const at = Date.now()
    const operationId = `${BOT_ROOM_POST_PREFIX}turn:${key}`
    const turn: BotGroupTurn = {
      operationId,
      botId: bot.id,
      botName: bot.name,
      avatar: bot.avatar,
      ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
      ...(bot.avatarOutfit ? { avatarOutfit: bot.avatarOutfit } : {}),
      agent: bot.agent,
      sessionId: member.sessionId,
      // Its session never read the room before this line, so its next turn still quotes it all.
      mailbox: true,
      // The words are the line's own text, which room history quotes once, to every member.
      reply: null,
      frozenItems: botRoomPostItems(operationId, input.text, at)
    }
    const line = groups.store.append({
      id,
      groupId: room.id,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      author: { kind: 'bot', id: bot.id, name: bot.name },
      text: input.text,
      createdAt: at,
      fromPost: true,
      turns: [turn]
    })
    groups.store.setLatest(
      room.id,
      { authorName: bot.name, text: botGroupMessageSummary(line), at },
      { post: line.sequence }
    )
    return { line, fresh: true }
  })
  groups.changed(input.groupId)
  if (!made.fresh) {
    return { message: made.line, woke: [] }
  }
  noteUnread(groups, made.line)
  const [turn] = made.line.turns
  await handOffGroupMentions(
    groups,
    made.line,
    turn!,
    { full: input.text, text: input.text },
    groups.ownsDatabase
  )
  const after = groups.store.message(made.line.id) ?? made.line
  const handedOff = after.turns[0]?.handedOff ?? []
  const names = new Map(groups.runtime.parts.bots.records.list().map((bot) => [bot.id, bot.name]))
  return { message: after, woke: handedOff.map((botId) => names.get(botId) ?? botId) }
}

/** The room reads unread until seen, as after a member's reply (upstream's markBotGroupRoomUnread,
 *  which v1.4.314 folded into its reply note): where the host owns unread it notes the news. */
function noteUnread(groups: BotGroupRuntime, line: BotGroupMessage): void {
  try {
    const { runtime } = groups
    const group = botGroupRoomOfSession(runtime, line.turns[0]!.sessionId)?.group
    if (!group) {
      return
    }
    const facts = runtime.parts.sidebar.sidebarFacts
    if (facts) {
      facts.sortStamps.noteWorkspaceNews(folderWorkspaceKey(group.folderWorkspaceId))
      return
    }
    void runtime
      .updateFolderWorkspace(group.folderWorkspaceId, {
        isUnread: true,
        lastActivityAt: Date.now()
      })
      .catch((error: unknown) => console.warn('[bot-rooms] could not mark the room unread', error))
  } catch (error) {
    console.warn('[bot-rooms] could not mark the room unread', error)
  }
}
