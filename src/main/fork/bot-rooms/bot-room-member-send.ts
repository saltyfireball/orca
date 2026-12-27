// Fork (BAD-1112, FORK.md "Bot rooms" hardening): a room member's session takes turns only through
// the room's framed delivery (bot-group-delivery.ts, its own send), never a direct, unframed one.
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'

export const BOT_ROOM_MEMBER_SEND_REFUSED =
  "That chat is a bot's seat in a room; it takes messages only through the room."

/** `sendToSession` that refuses a `bot-group-member-...` session for every direct caller. */
export function refusingBotRoomMemberSends<Rest extends unknown[], T>(
  send: (botId: string, sessionId: string, ...rest: Rest) => Promise<T>
): (botId: string, sessionId: string, ...rest: Rest) => Promise<T> {
  return (botId, sessionId, ...rest) =>
    isBotGroupMemberSession(sessionId)
      ? Promise.reject(new Error(BOT_ROOM_MEMBER_SEND_REFUSED))
      : send(botId, sessionId, ...rest)
}

/** Throws the same refusal for a room member's session: for a send that swallows its own errors,
 *  such as an offer card's answer (`tellBotCardAnswer`), so the refusal still reaches the caller. */
export function assertNotBotRoomMemberSession(sessionId: string | undefined): void {
  if (sessionId !== undefined && isBotGroupMemberSession(sessionId)) {
    throw new Error(BOT_ROOM_MEMBER_SEND_REFUSED)
  }
}
