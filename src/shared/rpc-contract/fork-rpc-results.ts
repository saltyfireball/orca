import type { ForkBotChatCloseResult } from '../fork/bot-chat-hide'
import type { ForkBotChatOlderResult } from '../fork/bot-chat-list-filter'
import type { ForkBotRoomColorResult } from '../fork/bot-rooms'

/** The fork's methods the app calls with upstream's typed `callBotRpc`. */
export type ForkRpcResults = {
  'bots.items.owner.step': { eventId: string | null; completed: boolean; answered: boolean }
  'fork.botChat.close': ForkBotChatCloseResult
  'fork.botChat.older': ForkBotChatOlderResult
  'fork.botRooms.color': ForkBotRoomColorResult
}
