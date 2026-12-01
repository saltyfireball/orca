// Fork (BAD-1112, FORK.md "Bot rooms" hardening): a room member's session takes turns only through
// the room's framed delivery (bot-group-delivery.ts, its own send), never a direct, unframed one.
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'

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

/** The same refusal for a send whose session is optional (none means the bot's Chat), such as a card answer. */
export function refusingBotRoomMemberOptionalSends<Rest extends unknown[], T>(
  send: (botId: string, sessionId: string | undefined, ...rest: Rest) => Promise<T>
): (botId: string, sessionId: string | undefined, ...rest: Rest) => Promise<T> {
  return (botId, sessionId, ...rest) =>
    sessionId !== undefined && isBotGroupMemberSession(sessionId)
      ? Promise.reject(new Error(BOT_ROOM_MEMBER_SEND_REFUSED))
      : send(botId, sessionId, ...rest)
}
