// Bot rooms from the CLI (BAD-1092, FORK.md): the group room a selector names, read from
// `bots.groups.list`, which any caller on this computer may list.
import {
  botGroupRoom,
  findBotGroupRoom,
  type BotGroup,
  type BotGroupMember
} from '../../shared/bots/groups/bot-group'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

export type BotRoomPick = { group: BotGroup; threadId: string | undefined }

export function listBotRoomsResponse(client: HandlerContext['client']) {
  return client.call<{ groups: BotGroup[] }>('bots.groups.list')
}

export async function listBotRooms(client: HandlerContext['client']): Promise<BotGroup[]> {
  return (await listBotRoomsResponse(client)).result.groups
}

/** The shortest id prefix a selector may use (BAD-1242): `c3a28204` for a UUID's first group. */
export const BOT_ROOM_ID_PREFIX_MIN = 8

function roomIdLabel(group: BotGroup, threadId: string | undefined): string {
  return threadId ? `${threadId} (thread of ${group.name})` : `${group.id} (${group.name})`
}

/** Every group or thread whose id starts with `key` (lowercase), when `key` is long enough. */
function roomsByIdPrefix(groups: readonly BotGroup[], key: string): BotRoomPick[] {
  if (key.length < BOT_ROOM_ID_PREFIX_MIN) {
    return []
  }
  return groups.flatMap((group) => [
    ...(group.id.toLowerCase().startsWith(key) ? [{ group, threadId: undefined }] : []),
    ...(group.threads ?? [])
      .filter((entry) => entry.id.toLowerCase().startsWith(key))
      .map((entry) => ({ group, threadId: entry.id }))
  ])
}

/** The room `selector` names: a group id, a thread id, a group's name in any case, or the first
 *  8 or more characters of exactly one group or thread id (BAD-1242). More than one match is
 *  refused with the full ids, never picked by guess. `thread` (a thread id) picks one of that
 *  group's threads. */
export function pickBotRoom(
  groups: readonly BotGroup[],
  selector: string,
  thread?: string
): BotRoomPick {
  const key = selector.trim().toLowerCase()
  const byName = groups.filter((group) => group.name.toLowerCase() === key)
  if (byName.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `More than one group room is named ${selector}: use its id (${byName.map((group) => group.id).join(', ')}).`
    )
  }
  const byPrefix = roomsByIdPrefix(groups, key)
  const exact =
    findBotGroupRoom(groups, selector.trim()) ??
    (byName[0] ? { group: byName[0], threadId: undefined } : null)
  if (!exact && byPrefix.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `More than one group room id starts with ${selector.trim()}: use the full id (${byPrefix.map((pick) => roomIdLabel(pick.group, pick.threadId)).join(', ')}).`
    )
  }
  const found = exact ?? byPrefix[0] ?? null
  if (!found) {
    const rooms = groups.map((group) => `${group.name} (${group.id})`)
    throw new RuntimeClientError(
      'invalid_argument',
      `No group room ${selector}. Rooms: ${rooms.length > 0 ? rooms.join(', ') : '(none)'}`
    )
  }
  if (thread === undefined || thread === found.threadId) {
    return found
  }
  if (found.threadId !== undefined || !found.group.threads?.some((entry) => entry.id === thread)) {
    throw new RuntimeClientError('invalid_argument', `No thread ${thread} in ${found.group.name}.`)
  }
  return { group: found.group, threadId: thread }
}

/** The members of the picked room: a thread's own sessions, or the original room's. */
export function botRoomMembers(pick: BotRoomPick): BotGroupMember[] {
  return botGroupRoom(pick.group, pick.threadId).members
}

/** `room:<roomId>[:<threadId>]` for `--runs-in`: the room member session `botId` has there. */
export async function botRoomRunsIn(
  client: HandlerContext['client'],
  value: string,
  bot: { id: string; name: string }
): Promise<{ sessionId: string }> {
  const [roomId, threadId, ...rest] = value.split(':')
  if (!roomId?.trim() || rest.length > 0 || threadId?.trim() === '') {
    throw new RuntimeClientError('invalid_argument', '--runs-in must be room:<roomId>[:<threadId>]')
  }
  const pick = pickBotRoom(await listBotRooms(client), roomId, threadId?.trim())
  const member = botRoomMembers(pick).find((entry) => entry.botId === bot.id)
  if (!member) {
    throw new RuntimeClientError(
      'invalid_argument',
      `${bot.name} is not a member of ${pick.group.name}${pick.threadId ? "'s thread" : ''}, so its runs can't post there.`
    )
  }
  return { sessionId: member.sessionId }
}

export const BOT_ROOM_RUNS_IN_PREFIX = 'room:'

/** The chat a `--runs-in room:<roomId>[:<threadId>]` names: `bot`'s member session in that room,
 *  so its runs post there as caller-chat room automations do. Empty for any other --runs-in. */
export async function forkRoomRunsInChat(
  client: HandlerContext['client'],
  raw: string | undefined,
  bot: { id: string; name?: string }
): Promise<{ chat?: { sessionId: string } }> {
  if (!raw?.startsWith(BOT_ROOM_RUNS_IN_PREFIX)) {
    return {}
  }
  const chat = await botRoomRunsIn(client, raw.slice(BOT_ROOM_RUNS_IN_PREFIX.length), {
    id: bot.id,
    name: bot.name ?? 'This bot'
  })
  return { chat }
}
