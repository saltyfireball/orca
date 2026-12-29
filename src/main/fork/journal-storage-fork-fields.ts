// Fork fields of the journal's stored message body (FORK.md "Bot rooms", "Item comment poster").
// journal-storage-schema.ts sits at max-lines, so they join its object in one spread (BAD-1640).
// Built when called, inside that file's lazy schema.
import * as z from 'zod'
import { BotRoomTurnPostSchema } from '../../shared/fork/bot-room-turn-poster'

// Upstream's own (and zod), through this import so that file keeps one import line for the fork.
export { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
export { z } from 'zod'

export function forkMessageFields() {
  return {
    forkRoomTurn: z
      .object({
        roomId: z.string(),
        threadId: z.string().optional(),
        posts: z.array(BotRoomTurnPostSchema).optional()
      })
      .optional(),
    forkItemCommentBy: z.enum(['owner', 'owner-token', 'device', 'bot', 'unknown']).optional()
  }
}

/** `typedBy`'s share stamps (BAD-2165), on a device's and an agent's message. */
export const forkMessageShares = () =>
  z.array(z.object({ botId: z.string(), accountId: z.string() })).optional()
