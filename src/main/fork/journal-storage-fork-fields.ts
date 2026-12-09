// Fork fields of the journal's stored message body (FORK.md "Bot rooms", "Item comment poster").
// journal-storage-schema.ts sits at max-lines, so they join its object in one spread (BAD-1640).
// Built when called, inside that file's lazy schema.
import * as z from 'zod'
import { BotRoomTurnPostSchema } from '../../shared/fork/bot-room-turn-poster'

export function forkStoredMessageFields() {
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
