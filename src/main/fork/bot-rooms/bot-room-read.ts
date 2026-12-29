// Bot rooms from the CLI (BAD-1092, FORK.md): one room's lines as a reader outside Orca needs them,
// each with its author, sequence, thread and time, the turns it started and their saved replies,
// and the room's reply mode, which says who a post with no @Name reaches.
import type { BotGroup, BotGroupMessage, BotGroupTurn } from '../../../shared/bots/groups/bot-group'
import type {
  BotRoomLineKind,
  BotRoomLineRead,
  BotRoomReplyMode,
  BotRoomTurnRead,
  ForkBotRoomReadResult
} from '../../../shared/fork/bot-rooms'
import { completedGroupReplies } from '../../bots/groups/bot-group-completed-replies'
import type { BotGroupRuntime } from '../../bots/groups/bot-group-runtime'

function lineKind(message: BotGroupMessage): BotRoomLineKind {
  if (message.author.kind === 'owner') {
    return message.automationRun ? 'automation' : 'post'
  }
  if (message.fromPost) {
    return 'bot-post'
  }
  if (message.fromItems) {
    return 'items'
  }
  if (message.fromReports) {
    return 'reports'
  }
  return message.mentioned ? 'handoff' : 'mail'
}

function turnRead(turn: BotGroupTurn, completed: ReadonlyMap<string, string>): BotRoomTurnRead {
  const text = completed.get(turn.operationId)
  const state: BotRoomTurnRead['state'] =
    turn.error !== undefined
      ? 'failed'
      : turn.revoked
        ? 'left'
        : text !== undefined
          ? 'replied'
          : turn.reply === null
            ? 'no-reply'
            : 'open'
  return {
    bot: turn.botName,
    botId: turn.botId,
    state,
    ...(text !== undefined ? { text } : {}),
    ...(turn.error !== undefined ? { error: turn.error } : {}),
    ...(turn.mailbox ? { mail: true as const } : {})
  }
}

export function botRoomReplyMode(
  group: BotGroup,
  names: ReadonlyMap<string, string>
): BotRoomReplyMode {
  const mode = group.replyMode
  return mode.kind === 'bot'
    ? { kind: 'bot', botId: mode.botId, botName: names.get(mode.botId) ?? null }
    : { kind: mode.kind }
}

/** Each turn's finished reply; the saved ones only when a member chat cannot be read now. */
async function replies(
  groups: BotGroupRuntime,
  messages: readonly BotGroupMessage[]
): Promise<ReadonlyMap<string, string>> {
  try {
    return await completedGroupReplies(groups, messages)
  } catch (error) {
    console.warn('[bot-rooms] read saved replies only', error)
    return new Map(
      messages.flatMap((message) =>
        message.turns.flatMap((turn) =>
          turn.reply ? [[turn.operationId, turn.reply] as const] : []
        )
      )
    )
  }
}

export async function readBotRoom(
  groups: BotGroupRuntime,
  input: { groupId: string; threadId?: string; beforeSequence?: number; limit?: number }
): Promise<ForkBotRoomReadResult> {
  const group = groups.store.get(input.groupId)
  const room = groups.store.room(input.groupId, input.threadId)
  const messages = groups.store.roomMessages(
    input.groupId,
    input.threadId,
    input.limit ?? 40,
    input.beforeSequence
  )
  const completed = await replies(groups, messages)
  const names = new Map(groups.runtime.parts.bots.records.list().map((bot) => [bot.id, bot.name]))
  const lines: BotRoomLineRead[] = messages.map((message) => ({
    id: message.id,
    sequence: message.sequence,
    threadId: message.threadId ?? null,
    createdAt: message.createdAt,
    author: message.author,
    via: message.viaOwnerToken || message.fromPost ? 'owner-token' : null,
    kind: lineKind(message),
    text: message.text,
    rootRequestId: message.rootRequestId ?? null,
    turns: message.turns.map((turn) => turnRead(turn, completed)),
    remote: (message.remoteAsks ?? []).map((ask) => ({
      bot: ask.name,
      computer: ask.computer,
      state: ask.reply?.kind ?? ask.state,
      ...(ask.reply?.kind === 'answer' ? { text: ask.reply.text } : {})
    }))
  }))
  const first = messages[0]
  return {
    room: {
      groupId: group.id,
      name: group.name,
      threadId: input.threadId ?? null,
      threadTitle: input.threadId
        ? (group.threads?.find((thread) => thread.id === input.threadId)?.title ?? null)
        : null,
      replyMode: botRoomReplyMode(group, names),
      members: room.members.map((member) => ({
        botId: member.botId,
        name: names.get(member.botId) ?? member.botId
      }))
    },
    messages: lines,
    hasEarlier:
      first !== undefined &&
      groups.store.roomMessages(input.groupId, input.threadId, 1, first.sequence).length > 0
  }
}
