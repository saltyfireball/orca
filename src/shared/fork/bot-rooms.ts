// Group rooms from the CLI (BAD-1092, FORK.md "Bot rooms from the CLI"): read a room, post into it
// as the owner or as one of its bot members, and Stop it, from a shell outside Orca (a bot's own
// service), authorized by the owner token as `orca bot item answer` is.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotAvatarColorSchema } from '../bots/avatars/bot-avatar-color'

export const FORK_BOT_ROOM_READ_METHOD = 'fork.botRooms.read'
export const FORK_BOT_ROOM_POST_METHOD = 'fork.botRooms.post'
export const FORK_BOT_ROOM_STOP_METHOD = 'fork.botRooms.stop'
/** BAD-1159: a group's sidebar row color, from its owner's window or phone, or by owner token. */
export const FORK_BOT_ROOM_COLOR_METHOD = 'fork.botRooms.color'

export const BOT_ROOM_READ_LIMIT_MAX = 200

const Room = lazyZodSchema(() =>
  z.object({
    ownerToken: z.string().min(1).max(200),
    groupId: z.string().min(1).max(128),
    /** One of the group's threads; absent for its original room. */
    threadId: z.string().min(1).max(128).optional()
  })
)

export const ForkBotRoomReadParams = Room.extend({
  beforeSequence: lazyZodSchema(() => z.number().int().positive().optional()),
  limit: lazyZodSchema(() => z.number().int().min(1).max(BOT_ROOM_READ_LIMIT_MAX).optional())
})

export const ForkBotRoomPostParams = Room.extend({
  text: lazyZodSchema(() =>
    z
      .string()
      .max(100_000)
      .refine((text) => text.trim().length > 0, 'Missing text')
  ),
  /** Posts as this member bot instead of the owner. */
  asBotId: lazyZodSchema(() => z.string().min(1).max(128).optional()),
  /** The caller's id for this post: a repeat returns the post already made. */
  requestId: lazyZodSchema(() => z.string().min(1).max(128).optional())
})

export const ForkBotRoomColorParams = lazyZodSchema(() =>
  z.object({
    /** Needed only outside the owner's window and phone (a shell). */
    ownerToken: z.string().min(1).max(200).optional(),
    groupId: z.string().min(1).max(128),
    /** `#rrggbb`; null clears it. */
    color: BotAvatarColorSchema.nullable()
  })
)

export type ForkBotRoomColorResult = { groupId: string; color: string | null }

export const ForkBotRoomStopParams = Room.extend({
  /** Stops only this member; absent stops every member of the room. */
  botId: lazyZodSchema(() => z.string().min(1).max(128).optional())
})

export type BotRoomReplyMode =
  | { kind: 'all' }
  | { kind: 'mentions' }
  | { kind: 'bot'; botId: string; botName: string | null }

/** Who wrote a room line: the owner, or a member bot. */
export type BotRoomAuthor = { kind: 'owner' } | { kind: 'bot'; id: string; name: string }

/** What a line is: a person's post, a bot member's post from outside the room, a hand-off one
 *  member's reply made, a member's mail turn, an item change, a late worker report, or an
 *  automation's run. */
export type BotRoomLineKind =
  | 'post'
  | 'bot-post'
  | 'handoff'
  | 'mail'
  | 'items'
  | 'reports'
  | 'automation'

export type BotRoomTurnState = 'replied' | 'no-reply' | 'failed' | 'left' | 'open'

export type BotRoomTurnRead = {
  bot: string
  botId: string
  state: BotRoomTurnState
  /** Its finished reply as room history holds it (the tail of a long one). */
  text?: string
  error?: string
  /** A mail or posted line's turn: the member's session never read the room history before it. */
  mail?: true
}

export type BotRoomLineRead = {
  id: string
  sequence: number
  threadId: string | null
  createdAt: number
  author: BotRoomAuthor
  /** `owner-token`: posted through the owner token (`orca bot room post`, as the owner or a member
   *  bot), not typed in the app (BAD-1123). Null otherwise, and on owner-token owner posts older
   *  builds stored. */
  via: 'owner-token' | null
  kind: BotRoomLineKind
  text: string
  /** The person's post (or own request) this line serves; null on a line that is its own. */
  rootRequestId: string | null
  turns: BotRoomTurnRead[]
  remote: { bot: string; computer: string; state: string; text?: string }[]
}

export type ForkBotRoomReadResult = {
  room: {
    groupId: string
    name: string
    threadId: string | null
    threadTitle: string | null
    replyMode: BotRoomReplyMode
    members: { botId: string; name: string }[]
  }
  messages: BotRoomLineRead[]
  hasEarlier: boolean
}

export type ForkBotRoomPostResult = {
  id: string
  sequence: number
  author: BotRoomAuthor
  /** The members the post woke: the reply-mode audience of an owner post, or the members a bot's
   *  post named with @Name (none when a limit or Pause all held it). */
  woke: string[]
}

export type ForkBotRoomStopMember = {
  /** The member's bot name. */
  bot: string
  /** Its chat was working (a turn running, or a sent message being taken up) when the Stop reached it. */
  wasRunning: boolean
  /** That running turn was stopped by its chat's own Stop. */
  stopped: boolean
}

export type ForkBotRoomStopResult = {
  /** Running member turns that were stopped (BAD-1306); 0 when nothing was running. */
  stopped: number
  /** Members asked to stop: every member of the room or thread, or the one `botId` names. */
  asked: number
  members: ForkBotRoomStopMember[]
  refused: string[]
}
