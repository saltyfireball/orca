// Bot rooms from the CLI (BAD-1092, FORK.md): `orca bot room list|members|read|post|stop`. list and
// members read `bots.groups.list`; read, post and stop go through the owner token.
import type { BotGroup } from '../../shared/bots/groups/bot-group'
import {
  FORK_BOT_ROOM_COLOR_METHOD,
  FORK_BOT_ROOM_POST_METHOD,
  FORK_BOT_ROOM_READ_METHOD,
  FORK_BOT_ROOM_STOP_METHOD,
  type BotRoomLineRead,
  type BotRoomReplyMode,
  type ForkBotRoomColorResult,
  type ForkBotRoomPostResult,
  type ForkBotRoomReadResult,
  type ForkBotRoomStopResult
} from '../../shared/fork/bot-rooms'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import { callBots, findBot, type BotsListResult } from '../bots/bot'
import { readOwnerToken } from './bot-item-answer'
import { readForkRowColorFlag } from './bot-set-profile'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  botRoomMembers,
  listBotRooms,
  listBotRoomsResponse,
  pickBotRoom,
  type BotRoomPick
} from './bot-room-lookup'

type Names = ReadonlyMap<string, string>

async function botNames(client: HandlerContext['client']): Promise<Names> {
  const { result } = await callBots<BotsListResult>(client, 'bots.list')
  return new Map(result.bots.map((bot) => [bot.id, bot.name]))
}

function modeText(mode: BotRoomReplyMode): string {
  return mode.kind === 'all'
    ? 'every member answers a post'
    : mode.kind === 'mentions'
      ? 'only members a post @mentions answer'
      : `${mode.botName ?? mode.botId} answers a post with no @Name`
}

function replyMode(group: BotGroup, names: Names): BotRoomReplyMode {
  const mode = group.replyMode
  return mode.kind === 'bot'
    ? { kind: 'bot', botId: mode.botId, botName: names.get(mode.botId) ?? null }
    : { kind: mode.kind }
}

function roomView(pick: BotRoomPick, names: Names) {
  const { group, threadId } = pick
  return {
    groupId: group.id,
    name: group.name,
    threadId: threadId ?? null,
    replyMode: replyMode(group, names),
    members: botRoomMembers(pick).map((member) => ({
      botId: member.botId,
      name: names.get(member.botId) ?? member.botId,
      ...(member.stoppedThroughSequence !== undefined
        ? { stoppedThrough: member.stoppedThroughSequence }
        : {})
    })),
    color: group.forkRowColor ?? null,
    remoteMembers: (group.remoteMembers ?? []).map((member) => ({
      name: member.name,
      computer: member.computer
    })),
    threads: threadId
      ? []
      : (group.threads ?? []).map((thread) => ({ id: thread.id, title: thread.title ?? null }))
  }
}

type RoomView = ReturnType<typeof roomView>

function roomText(room: RoomView): string {
  const members = [
    ...room.members.map((member) => member.name),
    ...room.remoteMembers.map((member) => `${member.name} (on ${member.computer})`)
  ]
  return [
    `${room.name}${room.threadId ? ` (thread ${room.threadId})` : ''}  id: ${room.groupId}`,
    `  members: ${members.join(', ') || '(none)'}`,
    `  reply mode: ${room.replyMode.kind} (${modeText(room.replyMode)})`,
    ...(room.color ? [`  color: ${room.color}`] : []),
    ...room.threads.map(
      (thread) => `  thread ${thread.id}${thread.title ? `: ${thread.title}` : ''}`
    )
  ].join('\n')
}

async function pickedRoom(ctx: HandlerContext): Promise<BotRoomPick> {
  return pickFrom(ctx, await listBotRooms(ctx.client))
}

function pickFrom(ctx: HandlerContext, groups: readonly BotGroup[]): BotRoomPick {
  return pickBotRoom(
    groups,
    getRequiredStringFlag(ctx.flags, 'room'),
    getOptionalStringFlag(ctx.flags, 'thread')
  )
}

function place(pick: BotRoomPick) {
  return { groupId: pick.group.id, ...(pick.threadId ? { threadId: pick.threadId } : {}) }
}

function authorName(line: BotRoomLineRead): string {
  const name = line.author.kind === 'owner' ? 'owner' : line.author.name
  return line.via === 'owner-token' ? `${name} via owner token` : name
}

function lineText(line: BotRoomLineRead): string {
  const head = `#${line.sequence} ${new Date(line.createdAt).toISOString()} ${authorName(line)} [${line.kind}]${line.threadId ? ` thread ${line.threadId}` : ''}`
  const turns = line.turns.map(
    (turn) =>
      `    ${turn.bot}: ${turn.state}${turn.mail ? ' (mail)' : ''}${turn.error ? ` - ${turn.error}` : ''}${turn.text ? `\n      ${turn.text.replace(/\n/g, '\n      ')}` : ''}`
  )
  const remote = line.remote.map(
    (ask) =>
      `    ${ask.bot} on ${ask.computer}: ${ask.state}${ask.text ? `\n      ${ask.text}` : ''}`
  )
  return [head, `  ${line.text.replace(/\n/g, '\n  ')}`, ...turns, ...remote].join('\n')
}

function readText(value: ForkBotRoomReadResult): string {
  const { room } = value
  return [
    `${room.name}${room.threadId ? ` (thread ${room.threadTitle ?? room.threadId})` : ''}: reply mode ${room.replyMode.kind} (${modeText(room.replyMode)}); members ${room.members.map((member) => member.name).join(', ') || '(none)'}`,
    ...(value.messages.length === 0 ? ['No lines.'] : value.messages.map(lineText)),
    ...(value.hasEarlier ? [`Earlier lines: --before ${value.messages[0]?.sequence ?? ''}`] : [])
  ].join('\n\n')
}

export const FORK_BOT_ROOM_HANDLERS: Record<string, CommandHandler> = {
  'bot room list': async ({ client, json }) => {
    const [response, names] = await Promise.all([listBotRoomsResponse(client), botNames(client)])
    const rooms = response.result.groups.map((group) =>
      roomView({ group, threadId: undefined }, names)
    )
    printResult({ ...response, result: { rooms } }, json, (value) =>
      value.rooms.length === 0 ? 'No group rooms.' : value.rooms.map(roomText).join('\n\n')
    )
  },
  'bot room members': async (ctx) => {
    const [response, names] = await Promise.all([
      listBotRoomsResponse(ctx.client),
      botNames(ctx.client)
    ])
    const pick = pickFrom(ctx, response.result.groups)
    printResult({ ...response, result: { room: roomView(pick, names) } }, ctx.json, (value) =>
      roomText(value.room)
    )
  },
  'bot room read': async (ctx) => {
    const pick = await pickedRoom(ctx)
    const before = getOptionalPositiveIntegerFlag(ctx.flags, 'before')
    const limit = getOptionalPositiveIntegerFlag(ctx.flags, 'limit')
    const response = await ctx.client.call<ForkBotRoomReadResult>(FORK_BOT_ROOM_READ_METHOD, {
      ownerToken: await readOwnerToken(ctx.flags, ctx.cwd),
      ...place(pick),
      ...(before !== undefined ? { beforeSequence: before } : {}),
      ...(limit !== undefined ? { limit } : {})
    })
    printResult(response, ctx.json, readText)
  },
  'bot room post': async (ctx) => {
    const pick = await pickedRoom(ctx)
    const asBot = getOptionalStringFlag(ctx.flags, 'as-bot')
    const bot = asBot ? await findBot(ctx.client, asBot) : null
    const requestId = getOptionalStringFlag(ctx.flags, 'request-id')
    const response = await ctx.client.call<ForkBotRoomPostResult>(FORK_BOT_ROOM_POST_METHOD, {
      ownerToken: await readOwnerToken(ctx.flags, ctx.cwd),
      ...place(pick),
      text: (await readTextOrFileFlag(ctx.flags, ctx.cwd, 'text', true)) ?? '',
      ...(bot ? { asBotId: bot.id } : {}),
      ...(requestId ? { requestId } : {})
    })
    printResult(response, ctx.json, (value) => {
      const who = value.author.kind === 'owner' ? 'you' : value.author.name
      const woke = value.woke.length > 0 ? `; it woke ${value.woke.join(', ')}` : '; it woke no one'
      return `Posted in ${pick.group.name} as ${who} (line ${value.sequence})${woke}.`
    })
  },
  'bot room color': async (ctx) => {
    const color = readForkRowColorFlag(ctx.flags)
    if (color === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Say the color: --color <color> or --color none.'
      )
    }
    const pick = await pickedRoom(ctx)
    const response = await ctx.client.call<ForkBotRoomColorResult>(FORK_BOT_ROOM_COLOR_METHOD, {
      ownerToken: await readOwnerToken(ctx.flags, ctx.cwd),
      groupId: pick.group.id,
      color
    })
    printResult(response, ctx.json, (value) =>
      value.color
        ? `${pick.group.name} is now ${value.color} in the Bots sidebar.`
        : `${pick.group.name} has no color now.`
    )
  },
  'bot room stop': async (ctx) => {
    const pick = await pickedRoom(ctx)
    const selector = getOptionalStringFlag(ctx.flags, 'bot')
    const botId = selector ? (await findBot(ctx.client, selector)).id : undefined
    const response = await ctx.client.call<ForkBotRoomStopResult>(FORK_BOT_ROOM_STOP_METHOD, {
      ownerToken: await readOwnerToken(ctx.flags, ctx.cwd),
      ...place(pick),
      ...(botId ? { botId } : {})
    })
    printResult(response, ctx.json, (value) =>
      [botRoomStopText(value, pick.group.name), ...value.refused].join('\n')
    )
  }
}

/** BAD-1306: counts only turns that were running, never the members merely asked to stop. */
export function botRoomStopText(value: ForkBotRoomStopResult, room: string): string {
  if (value.stopped === 0) {
    const unsure = value.refused.length > 0 || value.members.some((member) => member.wasRunning)
    return unsure
      ? `No running turn in ${room} was confirmed stopped; its members will start nothing from earlier posts.`
      : `Nothing was running in ${room}; its members will start nothing from earlier posts.`
  }
  const names = value.members.filter((member) => member.stopped).map((member) => member.bot)
  return `Stopped ${value.stopped} running turn${value.stopped === 1 ? '' : 's'} in ${room} (${names.join(', ')}).`
}
