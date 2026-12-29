import type { BotChatJournal } from '../../bots/turns/bot-turn-rows'

/** BAD-2174: a turn end asks for a peer chat's latest turn twice, for its web pages and for who wrote a
 *  fact; both are answered from one read. */
export function forkLatestTurnOnce(chats: BotChatJournal): BotChatJournal {
  const reads = new Map<string, ReturnType<BotChatJournal['latestTurn']>>()
  return {
    ...chats,
    latestTurn: (sessionId) => {
      const read = reads.get(sessionId) ?? chats.latestTurn(sessionId)
      reads.set(sessionId, read)
      return read
    }
  }
}
