// Bot rooms from the CLI (BAD-1092, FORK.md): read, post into and Stop a group room from a shell
// outside Orca, authorized by the owner token (BAD-737) as `orca bot item answer` is. The stock
// `bots.groups.*` methods stay the owner's window and phone only.
import { createHash } from 'node:crypto'
import {
  FORK_BOT_ROOM_COLOR_METHOD,
  FORK_BOT_ROOM_POST_METHOD,
  FORK_BOT_ROOM_READ_METHOD,
  FORK_BOT_ROOM_STOP_METHOD,
  ForkBotRoomColorParams,
  ForkBotRoomPostParams,
  ForkBotRoomReadParams,
  ForkBotRoomStopParams,
  type ForkBotRoomColorResult,
  type ForkBotRoomPostResult,
  type ForkBotRoomReadResult,
  type ForkBotRoomStopResult
} from '../../../../../shared/fork/bot-rooms'
import type { OwnerTokenStore } from '../../../../fork/owner-token/owner-token-store'
import { runtimeBotGroups } from '../../../../bots/groups/bot-group-runtime'
import { readBotRoom } from '../../../../fork/bot-rooms/bot-room-read'
import { postAsRoomBot } from '../../../../fork/bot-rooms/bot-room-post'
import { botRoomMemberStopped } from '../../../../fork/bot-rooms/bot-room-stop-turns'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { ownerTokenStore } from './fork-owner-token'
import { assertBotGroupOwner } from '../bots/groups/bot-groups'
import { setForkBotGroupRowColor } from '../../../../fork/bot-row-colors/bot-group-row-colors'

const BAD_TOKEN = 'The owner token is missing, wrong or revoked. Nothing was read or posted.'

async function admit(
  tokens: () => OwnerTokenStore,
  params: { ownerToken: string },
  context: RpcContext,
  what: string
) {
  if (!(await tokens().verify(params.ownerToken))) {
    console.warn(`[owner-token] refused a room ${what}: the token did not match`)
    throw new InvalidArgumentError(BAD_TOKEN)
  }
  context.runtime.parts.bots.records.assertEnabled()
  return runtimeBotGroups(context.runtime)
}

/** The room, refused when the group or the thread is not here. */
function requireRoom(
  groups: ReturnType<typeof runtimeBotGroups>,
  groupId: string,
  threadId: string | undefined
) {
  try {
    return groups.store.room(groupId, threadId)
  } catch {
    throw new InvalidArgumentError(
      threadId ? `No thread ${threadId} in that group room.` : `No group room ${groupId}.`
    )
  }
}

/** A stock send takes a UUID; the caller's request id maps to one, so a retry is the same post. */
function ownerMessageId(requestId: string | undefined): string {
  if (!requestId) {
    return crypto.randomUUID()
  }
  const hex = createHash('sha256').update(`bot-room:${requestId}`, 'utf8').digest('hex')
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export const forkBotRoomMethods = (tokens: () => OwnerTokenStore = ownerTokenStore) => [
  defineMethod({
    name: FORK_BOT_ROOM_READ_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotRoomReadParams,
    handler: async (params, context): Promise<ForkBotRoomReadResult> => {
      const groups = await admit(tokens, params, context, 'read')
      requireRoom(groups, params.groupId, params.threadId)
      return readBotRoom(groups, params)
    }
  }),
  defineMethod({
    name: FORK_BOT_ROOM_POST_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotRoomPostParams,
    handler: async (params, context): Promise<ForkBotRoomPostResult> => {
      const groups = await admit(tokens, params, context, 'post')
      const room = requireRoom(groups, params.groupId, params.threadId)
      if (params.asBotId !== undefined) {
        const { message, woke } = await postAsRoomBot(groups, {
          groupId: room.id,
          ...(params.threadId ? { threadId: params.threadId } : {}),
          botId: params.asBotId,
          text: params.text,
          ...(params.requestId ? { requestId: params.requestId } : {})
        }).catch((error: unknown) => {
          throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
        })
        console.info(
          `[owner-token] ${message.author.kind === 'bot' ? message.author.name : 'a bot'} posted in room ${room.id} (line ${message.sequence}) via owner token`
        )
        return { id: message.id, sequence: message.sequence, author: message.author, woke }
      }
      const message = await groups
        .send(
          {
            groupId: room.id,
            ...(params.threadId ? { threadId: params.threadId } : {}),
            revision: room.revision,
            messageId: ownerMessageId(params.requestId),
            text: params.text
          },
          { viaOwnerToken: true }
        )
        .catch((error: unknown) => {
          throw new InvalidArgumentError(error instanceof Error ? error.message : String(error))
        })
      console.info(
        `[owner-token] the owner posted in room ${room.id} (line ${message.sequence}) via owner token`
      )
      return {
        id: message.id,
        sequence: message.sequence,
        author: message.author,
        woke: message.turns.map((turn) => turn.botName)
      }
    }
  }),
  defineMethod({
    name: FORK_BOT_ROOM_STOP_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotRoomStopParams,
    handler: async (params, context): Promise<ForkBotRoomStopResult> => {
      const groups = await admit(tokens, params, context, 'stop')
      const room = requireRoom(groups, params.groupId, params.threadId)
      if (params.botId && !room.members.some((member) => member.botId === params.botId)) {
        throw new InvalidArgumentError(
          'That bot is not a member of this room. Nothing was stopped.'
        )
      }
      const asked = room.members.filter(
        (member) => !params.botId || member.botId === params.botId
      ).length
      let refused: string[] = []
      let members: ForkBotRoomStopResult['members'] = []
      try {
        const results = await groups.stop(room.id, params.botId, params.threadId)
        refused = results.flatMap((result) =>
          result.ok ? [] : [result.refusal?.message ?? 'Stop could not be confirmed.']
        )
        const names = new Map(
          groups.runtime.parts.bots.records.list().map((bot) => [bot.id, bot.name])
        )
        members = results.map((result) => ({
          bot: names.get(result.botId) ?? result.botId,
          wasRunning: result.wasRunning,
          stopped: botRoomMemberStopped(result)
        }))
      } catch (error) {
        // The room's cutoff is saved before the members' sessions are told; a session that can't
        // be reached still starts nothing new under the posts before the Stop.
        refused = [error instanceof Error ? error.message : String(error)]
      }
      const stopped = members.filter((member) => member.stopped).length
      console.info(`[owner-token] room ${room.id} stopped via owner token (${stopped} running)`)
      return { stopped, asked, members, refused }
    }
  }),
  defineMethod({
    name: FORK_BOT_ROOM_COLOR_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkBotRoomColorParams,
    handler: async (params, context): Promise<ForkBotRoomColorResult> => {
      // The owner's window and phone set it as they rename the group; a shell needs the owner token.
      if (params.ownerToken === undefined) {
        assertBotGroupOwner(context)
      }
      const groups =
        params.ownerToken === undefined
          ? runtimeBotGroups(context.runtime)
          : await admit(tokens, { ownerToken: params.ownerToken }, context, 'color')
      context.runtime.parts.bots.records.assertEnabled()
      requireRoom(groups, params.groupId, undefined)
      setForkBotGroupRowColor(params.groupId, params.color)
      groups.changed()
      return { groupId: params.groupId, color: params.color }
    }
  })
]

export const FORK_BOT_ROOM_METHODS = forkBotRoomMethods()
