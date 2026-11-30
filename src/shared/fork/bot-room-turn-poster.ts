// Fork (BAD-1150, FORK.md "Custom ACP agents"): who posted what a room turn serves, from the host's
// record of the post, never its text, for a custom ACP agent's `_meta.orca.author.poster`.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Most trusted first: a turn serving several posts reads the last of them. */
export const BOT_ROOM_TURN_POSTERS = [
  'owner',
  'automation',
  'item',
  'report',
  'bot',
  'handoff',
  'unknown'
] as const

export type BotRoomTurnPoster = (typeof BOT_ROOM_TURN_POSTERS)[number]

/** One post a turn serves; `deviceId` on the owner's post typed on a paired device, which reads
 *  `unknown` unless the owner marked that device as theirs when the turn is sent. */
export type BotRoomTurnPost = { poster: BotRoomTurnPoster; deviceId?: string }

export const BotRoomTurnPostSchema = lazyZodSchema(() =>
  z.object({
    poster: z.enum(BOT_ROOM_TURN_POSTERS),
    deviceId: z.string().min(1).optional()
  })
)

/** Where the owner's room post was typed, from the send's transport. Host-written. */
export type BotRoomPostTypedBy = { by: 'host' } | { by: 'device'; deviceId: string }

export const BotRoomPostTypedBySchema = lazyZodSchema(() =>
  z.discriminatedUnion('by', [
    z.object({ by: z.literal('host') }),
    z.object({ by: z.literal('device'), deviceId: z.string().min(1) })
  ])
)

/** The posters resolved, the least trusted; none or an unreadable one is `unknown`. The owner's
 *  post from a marked device names it. */
export function leastTrustedRoomPoster(
  posts: readonly BotRoomTurnPost[] | undefined,
  markedDevice: (deviceId: string) => string | null
): { poster: BotRoomTurnPoster; device?: string } {
  if (!posts?.length) {
    return { poster: 'unknown' }
  }
  let rank = 0
  let device: string | undefined
  for (const post of posts) {
    const name = post.deviceId && post.poster === 'unknown' ? markedDevice(post.deviceId) : null
    const poster: BotRoomTurnPoster = name ? 'owner' : post.poster
    const at = BOT_ROOM_TURN_POSTERS.indexOf(poster)
    if (at === -1) {
      return { poster: 'unknown' }
    }
    rank = Math.max(rank, at)
    device ??= name ?? undefined
  }
  const poster = BOT_ROOM_TURN_POSTERS[rank]
  return poster === 'owner' && device ? { poster, device } : { poster }
}
